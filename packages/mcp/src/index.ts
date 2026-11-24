import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { open, parseMasterKey, seal } from "@sa/storage";

/**
 * Client for a business's own MCP server (Streamable HTTP). Used by the web app
 * to discover tools when the owner connects a server, and by the worker to call
 * the approved read-only tools during an agent turn.
 */

export interface ServerRef {
  url: string;
  /** Bearer token, if the server needs one. */
  token: string | null;
}

export interface DiscoveredTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server marked it read-only (annotations.readOnlyHint). */
  readOnly: boolean;
  /** Hash of everything the model sees about the tool; changes when the server changes it. */
  hash: string;
}

export interface Discovery {
  serverName: string | null;
  instructions: string | null;
  tools: DiscoveredTool[];
}

export interface ToolResult {
  ok: boolean;
  /** Text for the model, capped at MAX_RESULT_CHARS. */
  text: string;
}

export class McpUrlError extends Error {}

export const MAX_TOOLS = 50;
export const MAX_RESULT_CHARS = 6000;
const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 15_000;

/** Local and http:// URLs are only for development (MCP_ALLOW_LOCAL=true). */
export const allowLocalServers = () => process.env.MCP_ALLOW_LOCAL === "true";

// ---------------------------------------------------------------- URL safety
/** Private, loopback, link-local or CGNAT address: never fetch these on behalf of a business. */
export function privateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
    return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
  }
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Parse and check an MCP server URL: https only, no credentials in the URL, and
 * no private, loopback or link-local hosts (so a business can't point the
 * worker at our own network). Resolves the host to check where it really goes.
 * DNS rebinding between this check and the request is not covered yet.
 */
export async function checkServerUrl(raw: string, allowLocal = allowLocalServers()): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new McpUrlError("That isn't a valid URL.");
  }
  if (url.username || url.password) throw new McpUrlError("Put the token in the token field, not in the URL.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = host === "localhost" || host.endsWith(".localhost") || (isIP(host) > 0 && privateIp(host));
  if (allowLocal && local) return url;
  if (url.protocol !== "https:") throw new McpUrlError("The server URL must start with https://");
  if (local || host.endsWith(".local") || host.endsWith(".internal")) throw new McpUrlError("That address isn't reachable from the internet.");
  if (!isIP(host)) {
    let addrs: { address: string }[];
    try {
      addrs = await lookup(host, { all: true });
    } catch {
      throw new McpUrlError(`Couldn't find ${host}. Check the URL.`);
    }
    if (addrs.some((a) => privateIp(a.address))) throw new McpUrlError("That address isn't reachable from the internet.");
  }
  return url;
}

// ---------------------------------------------------------------- tokens
const tokenAad = (businessId: string, connectionId: string) => `mcp-token:${businessId}:${connectionId}`;

/** Seal a bearer token for mcp_connections.auth_token_encrypted (STORAGE_MASTER_KEY). */
export function sealToken(businessId: string, connectionId: string, token: string): Buffer {
  return seal(parseMasterKey(process.env.STORAGE_MASTER_KEY), Buffer.from(token, "utf8"), tokenAad(businessId, connectionId));
}

export function openToken(businessId: string, connectionId: string, sealed: Buffer | null): string | null {
  if (!sealed) return null;
  return open(parseMasterKey(process.env.STORAGE_MASTER_KEY), sealed, tokenAad(businessId, connectionId)).toString("utf8");
}

// ---------------------------------------------------------------- hashing
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]));
  return v;
}

export function toolHash(t: Omit<DiscoveredTool, "hash">): string {
  return createHash("sha256")
    .update(JSON.stringify(stable({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly })))
    .digest("hex");
}

// ---------------------------------------------------------------- client
async function connect(ref: ServerRef): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const url = await checkServerUrl(ref.url);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: ref.token ? { headers: { authorization: `Bearer ${ref.token}` } } : undefined,
  });
  const client = new Client({ name: "sales-agent", version: "1.0.0" });
  await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  return { client, transport };
}

/** Connect, read the server's instructions and list its tools. */
export async function discover(ref: ServerRef): Promise<Discovery> {
  const { client } = await connect(ref);
  try {
    const tools: DiscoveredTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { timeout: CALL_TIMEOUT_MS });
      for (const t of page.tools) {
        const base = {
          name: t.name,
          title: t.title ?? t.annotations?.title ?? null,
          description: (t.description ?? "").slice(0, 2000),
          inputSchema: (t.inputSchema ?? { type: "object" }) as Record<string, unknown>,
          readOnly: t.annotations?.readOnlyHint === true,
        };
        tools.push({ ...base, hash: toolHash(base) });
      }
      cursor = page.nextCursor;
    } while (cursor && tools.length < MAX_TOOLS);
    return {
      serverName: client.getServerVersion()?.name ?? null,
      instructions: client.getInstructions()?.slice(0, 2000) ?? null,
      tools: tools.slice(0, MAX_TOOLS),
    };
  } finally {
    await client.close().catch(() => {});
  }
}

export interface McpSession {
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

/** One connection reused for every call in an agent turn. */
export async function openSession(ref: ServerRef): Promise<McpSession> {
  const { client } = await connect(ref);
  return {
    async call(name, args) {
      try {
        const r = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
        return { ok: !r.isError, text: resultText(r as { content?: unknown; structuredContent?: unknown }) };
      } catch (e) {
        return { ok: false, text: `The tool failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) };
      }
    },
    close: () => client.close().catch(() => {}),
  };
}

/** Text content joined; structured content as JSON when there's no text. */
export function resultText(r: { content?: unknown; structuredContent?: unknown }): string {
  const parts = Array.isArray(r.content) ? r.content : [];
  let text = parts
    .map((p: { type?: string; text?: string }) => (p?.type === "text" && typeof p.text === "string" ? p.text : p?.type ? `[${p.type} omitted]` : ""))
    .filter(Boolean)
    .join("\n");
  if (!text && r.structuredContent) text = JSON.stringify(r.structuredContent);
  if (!text) text = "(no content)";
  return text.length > MAX_RESULT_CHARS ? text.slice(0, MAX_RESULT_CHARS) + "\n…(truncated)" : text;
}

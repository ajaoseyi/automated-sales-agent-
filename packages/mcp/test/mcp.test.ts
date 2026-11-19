import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { checkServerUrl, discover, McpUrlError, openSession, openToken, resultText, sealToken, toolHash } from "../src/index";

const TOKEN = "secret-token-1234567890";

function buildServer() {
  const s = new McpServer({ name: "fake-shop", version: "1.0.0" }, { instructions: "A fake shop." });
  s.registerTool(
    "get_order",
    { description: "Look up an order", inputSchema: { ref: z.string() }, annotations: { readOnlyHint: true } },
    async ({ ref }) => (ref === "A1" ? { content: [{ type: "text", text: '{"status":"shipped"}' }] } : { content: [{ type: "text", text: "Not found" }], isError: true }),
  );
  s.registerTool("cancel_order", { description: "Cancel an order", inputSchema: { ref: z.string() } }, async () => ({ content: [{ type: "text", text: "cancelled" }] }));
  return s;
}

let http: Server;
let url: string;

beforeAll(async () => {
  process.env.MCP_ALLOW_LOCAL = "true";
  process.env.STORAGE_MASTER_KEY = "a".repeat(64);
  http = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, JSON.parse(Buffer.concat(chunks).toString() || "null"));
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
});

afterAll(() => new Promise<void>((r) => http.close(() => r())));

describe("discover and call", () => {
  it("lists tools with read-only flags, instructions and stable hashes", async () => {
    const d = await discover({ url, token: TOKEN });
    expect(d.serverName).toBe("fake-shop");
    expect(d.instructions).toBe("A fake shop.");
    const byName = Object.fromEntries(d.tools.map((t) => [t.name, t]));
    expect(byName.get_order!.readOnly).toBe(true);
    expect(byName.cancel_order!.readOnly).toBe(false);
    const again = await discover({ url, token: TOKEN });
    expect(again.tools.map((t) => t.hash)).toEqual(d.tools.map((t) => t.hash));
  });

  it("calls a tool and reports tool errors as not ok", async () => {
    const s = await openSession({ url, token: TOKEN });
    expect(await s.call("get_order", { ref: "A1" })).toEqual({ ok: true, text: '{"status":"shipped"}' });
    expect((await s.call("get_order", { ref: "Z9" })).ok).toBe(false);
    await s.close();
  });

  it("fails to connect with a wrong token", async () => {
    await expect(discover({ url, token: "wrong" })).rejects.toThrow();
  });
});

describe("checkServerUrl", () => {
  it("allows only public https in production mode", async () => {
    await expect(checkServerUrl("http://example.com/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("https://127.0.0.1/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("https://10.0.0.5/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("https://[::1]/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("https://localhost/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("https://user:pw@8.8.8.8/mcp", false)).rejects.toBeInstanceOf(McpUrlError);
    await expect(checkServerUrl("not a url", false)).rejects.toBeInstanceOf(McpUrlError);
    expect((await checkServerUrl("https://8.8.8.8/mcp", false)).hostname).toBe("8.8.8.8");
  });
  it("allows local http when MCP_ALLOW_LOCAL is on", async () => {
    expect((await checkServerUrl("http://localhost:4000/mcp", true)).port).toBe("4000");
  });
});

describe("helpers", () => {
  it("seals tokens bound to the business and connection", () => {
    const sealed = sealToken("b1", "c1", "tok");
    expect(openToken("b1", "c1", sealed)).toBe("tok");
    expect(() => openToken("b2", "c1", sealed)).toThrow();
    expect(openToken("b1", "c1", null)).toBeNull();
  });
  it("hashes ignore key order but not content", () => {
    const a = { name: "t", title: null, description: "d", inputSchema: { type: "object", properties: { a: 1, b: 2 } }, readOnly: true };
    const b = { ...a, inputSchema: { properties: { b: 2, a: 1 }, type: "object" } };
    expect(toolHash(a)).toBe(toolHash(b));
    expect(toolHash({ ...a, description: "changed" })).not.toBe(toolHash(a));
  });
  it("caps and flattens results", () => {
    expect(resultText({ content: [{ type: "text", text: "x".repeat(7000) }] }).length).toBeLessThan(6100);
    expect(resultText({ structuredContent: { a: 1 } })).toBe('{"a":1}');
    expect(resultText({ content: [{ type: "image" }] })).toBe("[image omitted]");
  });
});

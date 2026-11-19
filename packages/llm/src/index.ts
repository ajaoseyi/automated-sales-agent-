/**
 * Minimal chat client for the providers in .env (Google, NVIDIA, Groq). All
 * three expose an OpenAI-compatible /chat/completions endpoint, so one fetch
 * call covers them. Profiles are "<provider>:<model-id>" with comma-separated
 * fallbacks, tried in order (LLM_CHAT_PRIMARY, then LLM_CHAT_FALLBACKS).
 */
import { startGeneration } from "./tracing";

export * from "./tracing";

type Provider = "google" | "nvidia" | "groq";

const PROVIDERS: Record<Provider, { key: string; baseUrl: string; defaultBase: string }> = {
  google: { key: "GOOGLE_API_KEY", baseUrl: "GOOGLE_BASE_URL", defaultBase: "https://generativelanguage.googleapis.com/v1beta/openai" },
  nvidia: { key: "NVIDIA_API_KEY", baseUrl: "NVIDIA_BASE_URL", defaultBase: "https://integrate.api.nvidia.com/v1" },
  groq: { key: "GROQ_API_KEY", baseUrl: "GROQ_BASE_URL", defaultBase: "https://api.groq.com/openai/v1" },
};

interface Target { provider: Provider; model: string; apiKey: string; baseUrl: string }

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }

function targets(profile: "CHAT" | "REASONING"): Target[] {
  const specs = [process.env[`LLM_${profile}_PRIMARY`], ...(process.env[`LLM_${profile}_FALLBACKS`] ?? "").split(",")]
    .map((s) => s?.trim())
    .filter((s): s is string => !!s);
  const out: Target[] = [];
  for (const spec of specs) {
    const i = spec.indexOf(":");
    const provider = spec.slice(0, i) as Provider;
    const p = PROVIDERS[provider];
    const apiKey = p && process.env[p.key];
    if (!p || !apiKey) continue;
    out.push({ provider, model: spec.slice(i + 1), apiKey, baseUrl: (process.env[p.baseUrl] || p.defaultBase).replace(/\/$/, "") });
  }
  return out;
}

/**
 * True when a provider key is configured AND the operator has allowed business
 * data to go to free-tier providers (ALLOW_REAL_DATA_ON_FREE_TIER=true).
 */
export function llmAvailable(profile: "CHAT" | "REASONING" = "CHAT"): boolean {
  return process.env.ALLOW_REAL_DATA_ON_FREE_TIER === "true" && targets(profile).length > 0;
}

export interface CallOpts {
  profile?: "CHAT" | "REASONING";
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  retries?: number;
  /** Generation name in Langfuse (default "llm"). */
  traceName?: string;
}

/** Send a chat request, falling back through the profile. Returns the reply text. */
export async function chat(messages: ChatMessage[], opts: CallOpts = {}): Promise<string> {
  return (await complete(messages, [], opts)).content;
}

// ---------------------------------------------------------------- tool calling
/** A function the model may call (OpenAI "tools" format). */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** JSON string, as the model produced it (may be invalid). */
  arguments: string;
}

export type ToolChatMessage =
  | ChatMessage
  | { role: "assistant"; content: string | null; tool_calls: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolChatReply {
  content: string;
  toolCalls: ToolCall[];
}

/** The assistant message to append to the history after a reply that called tools. */
export const assistantToolMessage = (r: ToolChatReply): ToolChatMessage => ({
  role: "assistant",
  content: r.content || null,
  tool_calls: r.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
});

/**
 * Like chat(), but the model may answer with tool calls instead of (or as well
 * as) text. All three providers take the OpenAI tools format.
 */
export async function chatWithTools(messages: ToolChatMessage[], tools: ToolSpec[], opts: CallOpts = {}): Promise<ToolChatReply> {
  const { content, toolCalls } = await complete(messages, tools, opts);
  return { content, toolCalls };
}

interface RawMessage {
  content?: string | null;
  /** NVIDIA / DeepSeek-style reasoning. */
  reasoning_content?: string | null;
  /** Groq-style reasoning. */
  reasoning?: string | null;
  tool_calls?: { id?: string; function?: { name?: string; arguments?: string | object } }[];
}

interface RawReply {
  choices?: { message?: RawMessage; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

// Gemma 4 can't switch thinking off and returns it inline as <thought>…</thought>.
const THOUGHT = /<thought>([\s\S]*?)<\/thought>/g;

/**
 * One request, falling back through the profile's targets with retries. Each
 * HTTP attempt is a Langfuse generation (input messages, output text, reasoning,
 * tool calls, token usage), so fallbacks and retries show in the trace.
 * A reply with neither text nor tool calls counts as a failure.
 */
async function complete(messages: ToolChatMessage[], tools: ToolSpec[], opts: CallOpts): Promise<ToolChatReply & { reasoning: string }> {
  if (!llmAvailable(opts.profile)) throw new Error("No LLM provider is available.");
  const timeout = opts.timeoutMs ?? Number(process.env.LLM_TIMEOUT_MS || 30_000);
  const retries = opts.retries ?? Number(process.env.LLM_MAX_RETRIES || 2);
  const temperature = opts.temperature ?? 0;
  const maxTokens = opts.maxTokens ?? 800;
  const toolDefs = tools.map((t) => ({ type: "function", function: t }));
  let lastError: unknown;
  for (const t of targets(opts.profile ?? "CHAT")) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      // Free tiers return 503 "high demand" in short bursts: back off before retrying.
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500 * attempt));
      const gen = startGeneration(opts.traceName ?? "llm", {
        model: t.model,
        modelParameters: { temperature, max_tokens: maxTokens },
        input: tools.length ? { messages, tools: toolDefs } : messages,
        metadata: { provider: t.provider, profile: opts.profile ?? "CHAT", attempt },
      });
      try {
        const res = await fetch(`${t.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${t.apiKey}` },
          body: JSON.stringify({
            model: t.model,
            messages,
            temperature,
            max_tokens: maxTokens,
            ...(tools.length ? { tools: toolDefs, tool_choice: "auto" } : {}),
          }),
          signal: AbortSignal.timeout(timeout),
        });
        if (!res.ok) {
          lastError = new Error(`${t.provider} ${res.status}`);
          gen.update({ level: "ERROR", statusMessage: `HTTP ${res.status}`, output: (await res.text().catch(() => "")).slice(0, 2000) });
          gen.end();
          // 4xx other than rate limiting won't get better on retry: try the next provider.
          if (res.status < 500 && res.status !== 429) break;
          continue;
        }
        const json = (await res.json()) as RawReply;
        const choice = json.choices?.[0];
        const msg = choice?.message;
        const rawContent = msg?.content ?? "";
        const reasoning = [msg?.reasoning_content, msg?.reasoning, ...[...rawContent.matchAll(THOUGHT)].map((m) => m[1])]
          .map((s) => s?.trim())
          .filter(Boolean)
          .join("\n\n");
        const content = rawContent.replace(THOUGHT, "").trim();
        const toolCalls: ToolCall[] = (msg?.tool_calls ?? [])
          .filter((c) => c.function?.name)
          .map((c, i) => ({
            id: c.id || `call_${i}`,
            name: c.function!.name!,
            arguments: typeof c.function!.arguments === "string" ? c.function!.arguments : JSON.stringify(c.function!.arguments ?? {}),
          }));
        const ok = !!(content || toolCalls.length);
        gen.update({
          output: { content, ...(reasoning ? { reasoning } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
          ...(json.usage
            ? { usageDetails: { input: json.usage.prompt_tokens ?? 0, output: json.usage.completion_tokens ?? 0, total: json.usage.total_tokens ?? 0 } }
            : {}),
          metadata: { finish_reason: choice?.finish_reason },
          ...(ok ? {} : { level: "ERROR" as const, statusMessage: "empty reply" }),
        });
        gen.end();
        if (ok) return { content, toolCalls, reasoning };
        lastError = new Error(`${t.provider} returned no content`);
      } catch (e) {
        lastError = e;
        gen.update({ level: "ERROR", statusMessage: e instanceof Error ? e.message : String(e) });
        gen.end();
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("LLM call failed");
}

/** Pull the first JSON object out of a model reply (tolerates ``` fences and chatter). */
export function parseJsonReply(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON in reply");
  return JSON.parse(text.slice(start, end + 1));
}

// ---------------------------------------------------------------- embeddings
/** The embedding target from LLM_EMBEDDING ("<provider>:<model>"), or null if unset / no key. */
export function embeddingModel(): { provider: Provider; model: string; dims: number } | null {
  const spec = process.env.LLM_EMBEDDING?.trim();
  if (!spec) return null;
  const i = spec.indexOf(":");
  const provider = spec.slice(0, i) as Provider;
  if (!PROVIDERS[provider] || !process.env[PROVIDERS[provider].key]) return null;
  return { provider, model: spec.slice(i + 1), dims: Number(process.env.LLM_EMBEDDING_DIMENSIONS || 768) };
}

/**
 * Embed texts with the configured model (OpenAI-compatible /embeddings).
 * Same data rule as chat: only when ALLOW_REAL_DATA_ON_FREE_TIER=true.
 * Returns one vector per input, each LLM_EMBEDDING_DIMENSIONS long.
 */
export async function embed(texts: string[], opts: { timeoutMs?: number } = {}): Promise<{ model: string; vectors: number[][] }> {
  const m = embeddingModel();
  if (!m || process.env.ALLOW_REAL_DATA_ON_FREE_TIER !== "true") throw new Error("No embedding model is available.");
  if (!texts.length) return { model: `${m.provider}:${m.model}`, vectors: [] };
  const p = PROVIDERS[m.provider];
  const base = (process.env[p.baseUrl] || p.defaultBase).replace(/\/$/, "");
  const gen = startGeneration("embed", { model: m.model, input: { count: texts.length }, metadata: { provider: m.provider } });
  try {
    const res = await fetch(`${base}/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env[p.key]}` },
      body: JSON.stringify({ model: m.model, input: texts, dimensions: m.dims }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    if (!res.ok) throw new Error(`${m.provider} embeddings ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    const json = (await res.json()) as { data?: { embedding: number[]; index?: number }[] };
    const rows = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== texts.length) throw new Error(`expected ${texts.length} embeddings, got ${rows.length}`);
    const vectors = rows.map((r) => r.embedding);
    if (vectors.some((v) => v.length !== m.dims)) throw new Error(`embedding size ${vectors[0]?.length} ≠ LLM_EMBEDDING_DIMENSIONS ${m.dims}`);
    gen.update({ output: { count: vectors.length, dims: m.dims } });
    return { model: `${m.provider}:${m.model}`, vectors };
  } catch (e) {
    gen.update({ level: "ERROR", statusMessage: e instanceof Error ? e.message : String(e) });
    throw e;
  } finally {
    gen.end();
  }
}

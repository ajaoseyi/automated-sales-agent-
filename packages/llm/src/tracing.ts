/**
 * Langfuse tracing (OpenTelemetry under the hood). Off unless LANGFUSE_PUBLIC_KEY
 * and LANGFUSE_SECRET_KEY are set; every helper here is then a plain pass-through.
 *
 * What a trace holds:
 *   agent-turn (agent)           input: customer message, output: reply sent
 *     llm (generation) ×N        input: messages + tools, output: text, reasoning, tool calls, usage
 *     <tool name> (tool) ×N      input: arguments, output: result text
 *
 * Each process calls initTracing() once at startup and shutdownTracing() on exit.
 */
import { LangfuseSpanProcessor } from "@langfuse/otel";
import {
  propagateAttributes,
  startActiveObservation,
  startObservation,
  type LangfuseObservationAttributes,
  type LangfuseObservationType,
} from "@langfuse/tracing";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

let provider: NodeTracerProvider | null = null;

export function tracingConfigured(): boolean {
  return !!(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY) && process.env.LANGFUSE_TRACING_ENABLED !== "false";
}

/** Start exporting spans to Langfuse. Safe to call more than once. */
export function initTracing(service: string): void {
  if (provider || !tracingConfigured()) return;
  // Keys and LANGFUSE_BASE_URL are read from the environment by the processor.
  const processor = new LangfuseSpanProcessor({
    environment: process.env.LANGFUSE_TRACING_ENVIRONMENT || process.env.NODE_ENV || "development",
    release: process.env.LANGFUSE_RELEASE || undefined,
  });
  provider = new NodeTracerProvider({ spanProcessors: [processor] });
  // Registers the global tracer provider and the AsyncLocalStorage context
  // manager, so nested calls (LLM, tools) attach to the enclosing turn.
  provider.register();
  console.log(`[tracing] Langfuse tracing on for ${service} -> ${process.env.LANGFUSE_BASE_URL || "https://cloud.langfuse.com"}`);
}

/** Flush pending spans and stop. Call on process exit. */
export async function shutdownTracing(): Promise<void> {
  const p = provider;
  provider = null;
  await p?.shutdown().catch((e: unknown) => console.error("[tracing] shutdown failed:", e instanceof Error ? e.message : e));
}

export type TraceAttributes = LangfuseObservationAttributes;
export interface TraceHandle {
  update(attributes: TraceAttributes): void;
}
const NOOP: TraceHandle = { update() {} };

type ActiveStart = <R>(name: string, fn: (o: TraceHandle) => R, opts: { asType: LangfuseObservationType }) => R;
type Start = (name: string, attrs: TraceAttributes, opts: { asType: LangfuseObservationType }) => TraceHandle & { end(): void };

/**
 * Run fn inside an observation. Anything traced inside fn (LLM calls, tools)
 * nests under it. A thrown error marks the observation ERROR and is rethrown.
 */
export async function traced<T>(
  name: string,
  opts: { type?: Exclude<LangfuseObservationType, "generation" | "event">; input?: unknown; metadata?: Record<string, unknown> },
  fn: (obs: TraceHandle) => Promise<T>,
): Promise<T> {
  if (!provider) return fn(NOOP);
  return (startActiveObservation as unknown as ActiveStart)(
    name,
    async (obs) => {
      obs.update({ input: opts.input, metadata: opts.metadata });
      try {
        return await fn(obs);
      } catch (e) {
        obs.update({ level: "ERROR", statusMessage: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    },
    { asType: opts.type ?? "span" },
  );
}

/**
 * Trace-level attributes for everything started inside fn: session (shown as
 * one thread in Langfuse), user, tags, metadata.
 */
export function withTraceAttributes<T>(
  attrs: { traceName?: string; sessionId?: string; userId?: string; tags?: string[]; metadata?: Record<string, string> },
  fn: () => Promise<T>,
): Promise<T> {
  if (!provider) return fn();
  return propagateAttributes(attrs, fn);
}

/** A leaf generation (one HTTP call to a model). Caller updates and ends it. */
export function startGeneration(name: string, attrs: TraceAttributes): TraceHandle & { end(): void } {
  if (!provider) return { ...NOOP, end() {} };
  return (startObservation as unknown as Start)(name, attrs, { asType: "generation" });
}

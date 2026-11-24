import type { ChatMessage } from "@sa/llm";
import { buildSystemPrompt, type AgentContext } from "./prompt";
import { factsPromptSection, type CaseFacts, type OrderFact } from "./facts";
import { HISTORY_LIMIT, summaryPromptSection } from "./summary";

/**
 * How much the agent remembers each turn. Production uses "C"; the context
 * benchmark (apps/worker/evals) compares all three on the same chats.
 *  - A: the last HISTORY_LIMIT messages only (the original behaviour)
 *  - B: A + case facts and the chat's orders with their live status
 *  - C: B + the rolling summary of older messages
 */
export type ContextVariant = "A" | "B" | "C";
export const CONTEXT_VARIANTS: readonly ContextVariant[] = ["A", "B", "C"];

export interface ContextInput {
  agent: AgentContext;
  facts: CaseFacts;
  orders: OrderFact[];
  summary: string | null;
  /** Oldest first; only the last HISTORY_LIMIT are used. */
  history: ChatMessage[];
}

/** The system prompt (before tool sections) and the history window for one turn. */
export function assembleContext(i: ContextInput, variant: ContextVariant = "C"): { system: string; history: ChatMessage[] } {
  let system = buildSystemPrompt(i.agent);
  if (variant !== "A") system += factsPromptSection(i.facts, i.orders);
  if (variant === "C") system += summaryPromptSection(i.summary);
  return { system, history: i.history.slice(-HISTORY_LIMIT) };
}

/** Rough token count (≈4 characters per token) for comparing prompt sizes. */
export const approxTokens = (system: string, history: ChatMessage[]): number =>
  Math.ceil((system.length + history.reduce((n, m) => n + m.content.length, 0)) / 4);

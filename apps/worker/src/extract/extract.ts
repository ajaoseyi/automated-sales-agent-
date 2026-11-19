import { z } from "zod";
import type { DocumentExtraction } from "@sa/db";

/**
 * Read one document's text and pull out the business's sales rules, FAQs and
 * (for WhatsApp chats) tone of voice. Pure apart from the injected `llm` call,
 * so it is unit-tested with a fake model.
 *
 * Trust rules:
 * - every rule/FAQ must carry an exact quote from the text; items whose quote
 *   can't be found in the text are dropped (counted in stats.dropped_unverified)
 * - situation keys must be from the known list; anything else becomes an
 *   "other" rule with a title
 */

export interface SituationRef {
  key: string;
  situation: string;
  capture: string;
}

export type LlmCall = (messages: { role: "system" | "user"; content: string }[]) => Promise<string>;

export const CHUNK_CHARS = 12_000;
export const MAX_CHUNKS = 6;

// ---------------------------------------------------------------- output schema
const str = (max: number) => z.string().trim().min(1).max(max);
const Item = z.object({ key: z.string().trim().nullish(), title: z.string().trim().max(120).nullish(), rule: str(600), evidence: str(400), internal: z.boolean().optional().default(false) });
const Faq = z.object({ q: str(300), a: str(800), evidence: str(400) });
const Tone = z.object({
  summary: str(400),
  formality: z.string().trim().max(60).default(""),
  languages: z.array(z.string().trim().max(40)).max(6).default([]),
  emoji: z.string().trim().max(60).default(""),
  greetings: z.array(z.string().trim().max(120)).max(6).default([]),
  phrases: z.array(z.string().trim().max(120)).max(10).default([]),
});

/** Validate item-by-item so one malformed entry doesn't throw away the rest. */
function parseLoose(raw: unknown) {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const ok = <T,>(schema: z.ZodType<T>, xs: unknown[]) => xs.flatMap((x) => {
    const r = schema.safeParse(x);
    return r.success ? [r.data] : [];
  });
  const rules = [...ok(Item, list(obj.situations)), ...ok(Item, list(obj.other_rules)).map((r) => ({ ...r, key: null }))];
  const tone = obj.tone ? Tone.safeParse(obj.tone) : null;
  return { rules, faqs: ok(Faq, list(obj.faqs)), tone: tone?.success ? tone.data : null };
}

// ---------------------------------------------------------------- quote checks
const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’‛`´]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\p{L}\p{N}'"₦%[\]-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** True when the quote (or each part of it around "..."/"…") appears in the source. */
export function quoteFound(quote: string, normalisedSource: string): boolean {
  const parts = quote.split(/\.\.\.|…/).map(normalise).filter((p) => p.length > 0);
  if (!parts.length) return false;
  if (parts.join("").length < 6) return false;
  return parts.every((p) => normalisedSource.includes(p));
}

// ---------------------------------------------------------------- chunking
/** Split on paragraph/line boundaries into chunks of at most `size` characters. */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let cur = "";
  for (const para of text.split(/(\n\s*\n|\n)/)) {
    if (cur.length + para.length > size && cur.trim()) {
      chunks.push(cur);
      cur = "";
    }
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size) chunks.push(para.slice(i, i + size));
      continue;
    }
    cur += para;
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

// ---------------------------------------------------------------- prompt
export function buildPrompt(opts: { kind: "document" | "chat"; businessName: string; situations: SituationRef[]; businessKnown?: boolean }) {
  const sits = opts.situations.map((s) => `- ${s.key}: ${s.situation} (look for: ${s.capture})`).join("\n");
  const chat = opts.kind === "chat";
  return [
    `You read material from ${opts.businessName}, a small Nigerian business that sells on WhatsApp, and extract the rules its sales assistant must follow.`,
    chat
      ? `The text is an exported WhatsApp chat between the business and customers. Names and phone numbers are replaced with labels. ${
          opts.businessKnown ? `"Business" is the business; "Customer N" are customers.` : `Work out which "Person" is the business (the one quoting prices, taking orders) and only learn from that person's replies.`
        } Learn rules ONLY from what the business consistently says or does, and describe its tone of voice.`
      : "The text is a document the owner uploaded (policy, price list, FAQ, notes).",
    "",
    "Situations (use these keys when a rule fits one):",
    sits,
    "",
    "Return ONE JSON object, no prose, in exactly this shape:",
    `{"situations":[{"key":"<situation key>","rule":"<instruction for the assistant, 1-2 sentences>","evidence":"<exact quote from the text>","internal":false}],`,
    ` "other_rules":[{"title":"<short title>","rule":"...","evidence":"<exact quote>","internal":false}],`,
    ` "faqs":[{"q":"<customer question>","a":"<answer>","evidence":"<exact quote>"}],`,
    ` "tone":${chat ? `{"summary":"<how the business writes, 1-2 sentences>","formality":"<casual|friendly|formal>","languages":["English","Pidgin",...],"emoji":"<none|light|heavy>","greetings":["..."],"phrases":["..."]}` : "null"}}`,
    "",
    "Rules for you:",
    "- Only include what the text actually says. Never guess, generalise or invent policies, prices or promises.",
    "- evidence MUST be copied word-for-word from the text (max 200 characters). Items without a real quote are discarded.",
    "- Write each rule as an instruction to a sales assistant, in plain English, keeping exact numbers (₦ amounts, days, sizes).",
    "- internal=true for things the assistant must NOT tell customers (cost prices, lowest acceptable price, staff notes, supplier details).",
    "- Skip greetings and small talk as rules. Skip product prices (they come from the product list) unless they are a policy (e.g. bulk discounts).",
    "- If nothing useful is in the text, return empty lists.",
  ].join("\n");
}

// ---------------------------------------------------------------- orchestration
export interface ExtractInput {
  kind: "document" | "chat";
  /** Text AFTER redaction (exactly what the model sees). */
  text: string;
  businessName: string;
  situations: SituationRef[];
  businessKnown?: boolean;
  redactions: number;
  llm: LlmCall;
}

export async function extractFromText(input: ExtractInput): Promise<DocumentExtraction> {
  const all = chunkText(input.text);
  const chunks = all.slice(0, MAX_CHUNKS);
  const system = buildPrompt(input);
  const known = new Set(input.situations.map((s) => s.key));
  const source = normalise(input.text);

  const rules: DocumentExtraction["situations"] = [];
  const other: DocumentExtraction["other_rules"] = [];
  const faqs: DocumentExtraction["faqs"] = [];
  let tone: DocumentExtraction["tone"] = null;
  let dropped = 0;
  let calls = 0;
  const seen = new Set<string>();

  for (const [i, chunk] of chunks.entries()) {
    const label = chunks.length > 1 ? `Part ${i + 1} of ${chunks.length}.\n` : "";
    let parsed: ReturnType<typeof parseLoose> | null = null;
    let lastErr: unknown;
    // One retry with a nudge if the reply isn't JSON.
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      calls++;
      const reply = await input.llm([
        { role: "system", content: system },
        { role: "user", content: `${label}TEXT START\n${chunk}\nTEXT END${attempt ? "\n\nYour last reply was not valid JSON. Reply with the JSON object only." : ""}` },
      ]);
      try {
        parsed = parseLoose(firstJsonObject(reply));
      } catch (e) {
        lastErr = e;
      }
    }
    if (!parsed) throw new Error(`model did not return JSON (${lastErr instanceof Error ? lastErr.message : "unknown"})`);

    for (const r of parsed.rules) {
      if (!quoteFound(r.evidence, source)) {
        dropped++;
        continue;
      }
      const dedupe = `${r.key ?? r.title}|${normalise(r.rule)}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const evidence = r.evidence.slice(0, 300);
      if (r.key && known.has(r.key)) rules.push({ key: r.key, rule: r.rule, evidence, internal: r.internal });
      else other.push({ title: (r.title || r.key || "Other rule").replace(/_/g, " ").slice(0, 120), rule: r.rule, evidence, internal: r.internal });
    }
    for (const f of parsed.faqs) {
      if (!quoteFound(f.evidence, source)) {
        dropped++;
        continue;
      }
      if (faqs.some((x) => normalise(x.q) === normalise(f.q))) continue;
      faqs.push({ q: f.q, a: f.a });
    }
    if (input.kind === "chat" && parsed.tone && !tone) tone = parsed.tone;
  }

  return {
    kind: input.kind,
    situations: rules,
    other_rules: other,
    faqs,
    tone,
    stats: { chunks: chunks.length, dropped_unverified: dropped, redactions: input.redactions, model_calls: calls, truncated: all.length > chunks.length },
  };
}

/** First balanced {...} in a reply (tolerates ``` fences, chatter, and braces inside strings). */
export function firstJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("no JSON object in reply");
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error("unterminated JSON object in reply");
}

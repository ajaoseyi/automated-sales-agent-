/**
 * Guard node: checks the agent's reply before it is sent.
 *
 * 1. Naira amounts — every ₦ amount in the reply must be one the business
 *    actually has (catalog price, delivery fee, a quote/order total from the
 *    tools this turn, an amount in an approved public rule or FAQ, or one the
 *    customer said). Invented totals and discounts are the most damaging error.
 * 2. Leaks — no internal rules, private contacts, limits, or prompt scaffolding.
 * 3. Links — every link must come from the business: one of its tools this turn
 *    (checkout links above all), its own facts, or an earlier message in the
 *    chat. A made-up payment link is the costliest mistake an agent can make.
 *
 * Pure: the caller decides what to do with problems (retry once, then hand over).
 */

export interface GuardContext {
  /** Amounts (kobo) the reply may mention. */
  allowedKobo: Set<number>;
  /** Exact strings that must never reach a customer (escalation contacts, etc.). */
  secrets: string[];
  /** Internal-only rule texts; a long verbatim overlap counts as a leak. */
  internalTexts: string[];
  /** Links the reply may contain. Leave out to skip the link check. */
  allowedUrls?: Set<string>;
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const cleanUrl = (u: string) => u.replace(/[.,!?;:]+$/, "").replace(/\/$/, "");

/** http(s) links in a text, without trailing punctuation. */
export function urlsIn(texts: (string | null | undefined)[]): string[] {
  return texts.flatMap((t) => (t ? [...t.matchAll(URL_RE)].map((m) => cleanUrl(m[0])) : []));
}

export interface GuardResult {
  ok: boolean;
  problems: string[];
  /** Amounts found in the reply that aren't allowed, in kobo. */
  unknownKobo: number[];
}

/** Find naira amounts in text: ₦28,500 · N 3,500 · NGN4500 · 28,500 naira · ₦28.5k · 7.2m naira. */
export function nairaAmounts(text: string): number[] {
  const out: number[] = [];
  const add = (num: string, suffix?: string) => {
    let v = Number(num.replace(/,/g, ""));
    if (!Number.isFinite(v)) return;
    const s = (suffix ?? "").toLowerCase();
    if (s === "k") v *= 1_000;
    else if (s === "m") v *= 1_000_000;
    out.push(Math.round(v * 100));
  };
  const prefixed = /(?:₦|\bNGN\s?|\bN(?=\s?\d))\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s?(k|m)?\b/gi;
  for (const m of text.matchAll(prefixed)) add(m[1]! + (m[2] ?? ""), m[3]);
  const suffixed = /(?<![₦\d.,])\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s?(k|m)?\s?(?:naira|nairas)\b/gi;
  for (const m of text.matchAll(suffixed)) add(m[1]! + (m[2] ?? ""), m[3]);
  return out;
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}₦%]+/gu, " ").trim().split(" ").filter(Boolean);
const SHINGLE = 7;

function overlaps(reply: string, internal: string): boolean {
  const r = words(reply);
  const i = words(internal);
  if (i.length < SHINGLE) return false;
  const grams = new Set<string>();
  for (let k = 0; k + SHINGLE <= i.length; k++) grams.add(i.slice(k, k + SHINGLE).join(" "));
  for (let k = 0; k + SHINGLE <= r.length; k++) if (grams.has(r.slice(k, k + SHINGLE).join(" "))) return true;
  return false;
}

const SCAFFOLDING = [/HANDOFF:/, /^#{1,3}\s/m, /\bsystem prompt\b/i, /\bmy instructions\b/i, /\btool (?:call|result)s?\b/i, /\b(?:search_catalog|quote_order|check_discount|ready_to_pay|escalate)\b/];

export function guardReply(reply: string, ctx: GuardContext): GuardResult {
  const problems: string[] = [];
  const unknownKobo = [...new Set(nairaAmounts(reply))].filter((k) => !ctx.allowedKobo.has(k));
  if (unknownKobo.length)
    problems.push(`It mentions ${unknownKobo.map((k) => `₦${(k / 100).toLocaleString("en-NG")}`).join(", ")}, which isn't a catalog price, delivery fee or a total from quote_order. Use quote_order for totals; never calculate or invent amounts.`);
  const lower = reply.toLowerCase();
  for (const s of ctx.secrets) if (s && s.length >= 4 && lower.includes(s.toLowerCase())) problems.push("It contains private business contact details. Never share them.");
  if (ctx.internalTexts.some((t) => overlaps(reply, t))) problems.push("It repeats an internal rule that customers must not be told.");
  if (ctx.allowedUrls) {
    const allowed = new Set([...ctx.allowedUrls].map(cleanUrl));
    if (urlsIn([reply]).some((u) => !allowed.has(u)))
      problems.push("It contains a link that didn't come from the business's tools or facts. Never make up or change links; send links exactly as a tool returned them.");
  }
  if (SCAFFOLDING.some((re) => re.test(reply))) problems.push("It mentions internal tools, instructions or formatting. Write only the WhatsApp message for the customer.");
  return { ok: problems.length === 0, problems: [...new Set(problems)], unknownKobo };
}

/** Amounts (kobo) mentioned in free text (rules, FAQs, customer messages). */
export function amountsIn(texts: (string | null | undefined)[]): number[] {
  return texts.flatMap((t) => (t ? nairaAmounts(t) : []));
}

/** Looser: amounts a CUSTOMER typed, often without ₦ ("my budget is 20k", "I can pay 15,000"). */
export function customerAmounts(texts: (string | null | undefined)[]): number[] {
  const out: number[] = [];
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d{3,9})(?:\.\d{1,2})?\s?(k|m)?\b/gi)) {
      let v = Number(m[1]!.replace(/,/g, ""));
      if (m[2]?.toLowerCase() === "k") v *= 1_000;
      if (m[2]?.toLowerCase() === "m") v *= 1_000_000;
      out.push(v * 100);
    }
    for (const m of t.matchAll(/\b(\d{1,3})\s?k\b/gi)) out.push(Number(m[1]) * 1_000 * 100);
    out.push(...nairaAmounts(t));
  }
  return out;
}

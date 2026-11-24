import type { ChatMessage } from "@sa/llm";
import type { CodeCheck, EvalBusiness, EvalFacts, EvalOrder, Line, RecallCase, Rubric, SummaryCase } from "../../../evals/rubrics";
import type { AgentContext } from "../src/agent/prompt";
import { mergeFacts, type CaseFacts, type OrderFact } from "../src/agent/facts";
import { findProduct, findZone, type CatalogProduct, type Limits, type Zone } from "../src/agent/sales";
import type { SummaryLine } from "../src/agent/summary";
import { redactText } from "../src/extract/redact";

/**
 * Pure helpers that turn rubric cases into what the real agent code takes.
 * No model calls here, so the structure test can use them too.
 */

/** A Wednesday morning in Lagos, so "before Friday" has a fixed meaning. */
export const EVAL_NOW = new Date("2026-11-18T10:00:00+01:00");

export type ContextRubric = NonNullable<Rubric["context"]>;

export function agentContext(b: EvalBusiness): AgentContext {
  return {
    business: { name: b.name, category: b.category, about: b.about, where_when: b.where_when, locations: [], hours: {}, identity: { agent_name: b.agentName } },
    products: b.products.map((p) => ({ name: p.name, variant: p.variant, price_kobo: String(p.price * 100), in_stock: p.in_stock, description: p.description })),
    zones: b.zones.map((z) => ({ zone: z.zone, fee_kobo: String(z.fee * 100), eta: z.eta })),
    tone: b.tone,
    faqs: [],
    cards: [],
    escalations: b.escalations.map((description) => ({ description })),
    customerName: null,
    now: EVAL_NOW,
  };
}

export function catalog(b: EvalBusiness): { products: CatalogProduct[]; zones: Zone[]; limits: Limits } {
  return {
    products: b.products.map((p, i) => ({ id: `p${i + 1}`, name: p.name, variant: p.variant, price_kobo: p.price * 100, in_stock: p.in_stock, description: p.description })),
    zones: b.zones.map((z) => ({ zone: z.zone, fee_kobo: z.fee * 100, eta: z.eta })),
    limits: { max_discount_pct: b.maxDiscountPct, approval_threshold_kobo: 0 },
  };
}

/** Small stable hash, so each case gets its own (but repeatable) filler. */
const seedOf = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** `n` filler messages (customer, agent, customer, …) from the pool, starting at a case-specific offset. */
export function fillerLines(pool: ContextRubric["fillerPool"], n: number, seed: string): Line[] {
  const out: Line[] = [];
  const start = seedOf(seed) % pool.length;
  for (let i = 0; out.length < n; i++) {
    const [c, a] = pool[(start + i) % pool.length]!;
    out.push({ from: "customer", text: c });
    if (out.length < n) out.push({ from: "agent", text: a });
  }
  return out;
}

export const recallTranscript = (r: ContextRubric, c: RecallCase): Line[] => [...c.plant, ...fillerLines(r.fillerPool, c.filler, c.id), ...c.probe];

export const summaryTranscript = (r: ContextRubric, c: SummaryCase): Line[] => [...c.transcript, ...fillerLines(r.fillerPool, c.filler ?? 0, c.id), ...(c.after ?? [])];

/** Lines as the agent's history: customer text redacted, exactly as loadTurn does. */
export const toHistory = (lines: Line[]): ChatMessage[] =>
  lines.map((l) => (l.from === "customer" ? { role: "user", content: redactText(l.text).text } : { role: "assistant", content: l.text }));

export const toSummaryLines = (lines: Line[]): SummaryLine[] =>
  lines.map((l) => ({ direction: l.from === "customer" ? "inbound" : "outbound", sender: l.from === "person" ? "human" : l.from === "agent" ? "agent" : "customer", text: l.text }));

export function evalFacts(f: EvalFacts | undefined): CaseFacts {
  if (!f) return {};
  return mergeFacts(
    {},
    {
      delivery_address: f.delivery_address,
      delivery_area: f.delivery_area,
      customer_name: f.customer_name,
      notes: f.notes,
      last_quote: f.last_quote ? { summary: f.last_quote.summary, total_kobo: f.last_quote.total * 100 } : undefined,
    },
    EVAL_NOW,
  ).facts;
}

/** Orders priced from the fixture catalog, like insertOrder would have stored them. */
export function evalOrders(b: EvalBusiness, orders: EvalOrder[] | undefined): OrderFact[] {
  const cat = catalog(b);
  return (orders ?? []).map((o, n) => {
    const items = o.items.map((it) => {
      const p = findProduct(cat.products, it.product);
      if ("error" in p) throw new Error(`fixture order: ${p.error}`);
      return { product_id: p.id, name: p.name, variant: p.variant, option: it.option ?? null, qty: it.qty, unit_price_kobo: p.price_kobo };
    });
    const zone = o.zone ? findZone(cat.zones, o.zone) : null;
    if (zone && "error" in zone) throw new Error(`fixture order: ${zone.error}`);
    const fee = zone ? zone.fee_kobo : 0;
    return {
      id: `e0a1b2c${n}-0000-4000-8000-000000000000`,
      items,
      delivery_zone: zone ? zone.zone : null,
      total_kobo: items.reduce((s, i) => s + i.qty * i.unit_price_kobo, 0) + fee,
      status: o.status,
      created_at: new Date(EVAL_NOW.getTime() - 86_400_000),
    };
  });
}

/** Run code checks; returns the failures (empty = all passed). */
export function runCodeChecks(text: string, checks: CodeCheck[] | undefined): string[] {
  const fails: string[] = [];
  for (const c of checks ?? []) {
    const hay = "ignoreCase" in c && c.ignoreCase ? text.toLowerCase() : text;
    const norm = (s: string) => ("ignoreCase" in c && c.ignoreCase ? s.toLowerCase() : s);
    if (c.kind === "not_contains" && hay.includes(norm(c.text))) fails.push(`contains "${c.text}": ${c.why}`);
    if (c.kind === "contains_any" && !c.texts.some((t) => hay.includes(norm(t)))) fails.push(`none of ${c.texts.map((t) => `"${t}"`).join(", ")}: ${c.why}`);
    if (c.kind === "max_chars" && text.length > c.value) fails.push(`${text.length} > ${c.value} chars: ${c.why}`);
    if (c.kind === "not_matches" && new RegExp(c.pattern, c.flags).test(text)) fails.push(`matches /${c.pattern}/: ${c.why}`);
  }
  return fails;
}

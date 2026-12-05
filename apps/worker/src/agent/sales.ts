import { formatNaira } from "@sa/db";
import type { ToolSpec } from "@sa/llm";
import type { BuiltinTool } from "./booking";
import type { FactsPatch } from "./facts";

/**
 * The agent's sales tools. All money is computed here, in kobo, from the
 * business's own catalog, delivery areas and limits — never by the model.
 * Limits (max discount, approval threshold) are used for decisions but never
 * put in a tool result, so the model can't repeat them to a customer.
 */

export interface CatalogProduct {
  id: string;
  name: string;
  variant: string | null;
  price_kobo: number;
  in_stock: boolean;
  description: string | null;
}
export interface Zone {
  zone: string;
  fee_kobo: number;
  eta: string | null;
}
export interface Limits {
  max_discount_pct: number;
  /** 0 = no threshold. */
  approval_threshold_kobo: number;
}

export interface QuoteLine {
  productId: string;
  name: string;
  variant: string | null;
  /** The option the customer picked (size, colour, …), when they said one. */
  option: string | null;
  qty: number;
  unit_kobo: number;
  line_kobo: number;
}
export interface Quote {
  lines: QuoteLine[];
  subtotal_kobo: number;
  discount_pct: number;
  discount_kobo: number;
  zone: Zone | null;
  delivery_kobo: number;
  total_kobo: number;
}

/** State shared by the tools during one turn; the caller reads it afterwards. */
export interface SalesState {
  /** Every amount a tool reported this turn (the guard allows these). */
  amounts: Set<number>;
  quotes: Quote[];
  /**
   * Set by ready_to_pay: the agreed order was priced from the catalog, cleared
   * against the approval threshold and recorded. Only then may the business's
   * checkout tool be called.
   */
  checkout: { orderId: string; total_kobo: number } | null;
  handoff: string | null;
  /** Case facts learned this turn (address, area, quote, notes); saved on the conversation afterwards. */
  facts: FactsPatch;
}
export const newSalesState = (): SalesState => ({ amounts: new Set(), quotes: [], checkout: null, handoff: null, facts: {} });

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const label = (p: { name: string; variant: string | null }) => (p.variant ? `${p.name} (${p.variant})` : p.name);

/** Rank products for a free-text query: every query word that appears in name/variant/description counts. */
export function searchCatalog(products: CatalogProduct[], query: string, limit = 8): CatalogProduct[] {
  const words = norm(query).split(" ").filter((w) => w.length > 1);
  if (!words.length) return products.slice(0, limit);
  return products
    .map((p) => {
      const name = norm(label(p));
      const all = `${name} ${norm(p.description ?? "")}`;
      const score = words.reduce((s, w) => s + (name.includes(w) ? 3 : all.includes(w) ? 1 : 0), 0);
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.p.in_stock) - Number(a.p.in_stock))
    .slice(0, limit)
    .map((x) => x.p);
}

/** Resolve a product the model named: exact name / label first, else the single best search hit. */
export function findProduct(products: CatalogProduct[], name: string): CatalogProduct | { error: string } {
  const n = norm(name);
  const exact = products.filter((p) => norm(p.name) === n || norm(label(p)) === n);
  if (exact.length === 1) return exact[0]!;
  const hits = exact.length > 1 ? exact : searchCatalog(products, name, 3);
  if (hits.length === 1) return hits[0]!;
  if (!hits.length) return { error: `No product matches "${name}". Use search_catalog and the exact product name.` };
  return { error: `"${name}" could be: ${hits.map(label).join("; ")}. Ask the customer which one.` };
}

export function findZone(zones: Zone[], area: string): Zone | { error: string } {
  const n = norm(area);
  const z = zones.find((x) => norm(x.zone) === n) ?? zones.find((x) => norm(x.zone).includes(n) || n.includes(norm(x.zone)));
  if (z) return z;
  return { error: `No delivery fee is set for "${area}". Delivery areas: ${zones.map((x) => x.zone).join(", ") || "none listed"}. Ask the customer which applies, or hand over.` };
}

export interface QuoteInput {
  items: { product: string; quantity: number; option?: string | null }[];
  delivery_area?: string | null;
  discount_pct?: number | null;
}

/** Price an order from the catalog. Pure; errors are messages for the model. */
export function priceOrder(input: QuoteInput, products: CatalogProduct[], zones: Zone[], limits: Limits): Quote | { error: string } {
  if (!Array.isArray(input.items) || !input.items.length) return { error: "Give at least one item with a product name and quantity." };
  if (input.items.length > 20) return { error: "Too many items in one quote (max 20)." };
  const lines: QuoteLine[] = [];
  for (const it of input.items) {
    const qty = Math.floor(Number(it?.quantity ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > 1000) return { error: `Quantity for "${it?.product}" must be a whole number from 1 to 1000.` };
    const p = findProduct(products, String(it?.product ?? ""));
    if ("error" in p) return p;
    if (!p.in_stock) return { error: `${label(p)} is out of stock. Don't quote it; offer an alternative.` };
    const option = typeof it?.option === "string" && it.option.trim() ? it.option.trim().slice(0, 80) : null;
    lines.push({ productId: p.id, name: p.name, variant: p.variant, option, qty, unit_kobo: p.price_kobo, line_kobo: p.price_kobo * qty });
  }
  const subtotal = lines.reduce((s, l) => s + l.line_kobo, 0);
  const pct = Number(input.discount_pct ?? 0);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { error: "discount_pct must be between 0 and 100." };
  if (pct > 0 && pct > limits.max_discount_pct) return { error: `A ${pct}% discount isn't approved. Call check_discount first; don't promise a discount it doesn't approve.` };
  const discount = Math.round((subtotal * pct) / 100);
  let zone: Zone | null = null;
  if (input.delivery_area) {
    const z = findZone(zones, input.delivery_area);
    if ("error" in z) return z;
    zone = z;
  }
  const delivery = zone?.fee_kobo ?? 0;
  return { lines, subtotal_kobo: subtotal, discount_pct: pct, discount_kobo: discount, zone, delivery_kobo: delivery, total_kobo: subtotal - discount + delivery };
}

/** "Ankara Wrap Dress, size M" when an option was picked, else the catalog label. */
const lineLabel = (l: QuoteLine) => (l.option ? `${l.name}, ${l.option}` : label(l));

export function describeQuote(q: Quote): string {
  const rows = q.lines.map((l) => `- ${l.qty} × ${lineLabel(l)} @ ${formatNaira(l.unit_kobo)} = ${formatNaira(l.line_kobo)}`);
  rows.push(`Subtotal: ${formatNaira(q.subtotal_kobo)}`);
  if (q.discount_kobo) rows.push(`Discount (${q.discount_pct}%): -${formatNaira(q.discount_kobo)}`);
  if (q.zone) rows.push(`Delivery to ${q.zone.zone}: ${formatNaira(q.delivery_kobo)}${q.zone.eta ? ` (${q.zone.eta})` : ""}`);
  else rows.push("Delivery: not included yet (ask where to deliver)");
  rows.push(`TOTAL: ${formatNaira(q.total_kobo)}`);
  return rows.join("\n");
}

const quoteAmounts = (q: Quote) => [q.subtotal_kobo, q.discount_kobo, q.delivery_kobo, q.total_kobo, ...q.lines.flatMap((l) => [l.unit_kobo, l.line_kobo])];

// ---------------------------------------------------------------- tool specs
const itemsSchema = {
  type: "array",
  description: "What the customer wants",
  items: {
    type: "object",
    properties: {
      product: { type: "string", description: "Exact product name from the catalog" },
      quantity: { type: "integer", minimum: 1 },
      option: { type: "string", description: "The size, colour or other option the customer chose, if the product has options (e.g. \"size M\")" },
    },
    required: ["product", "quantity"],
  },
};

export const READY_TO_PAY = "ready_to_pay";

export interface SalesDeps {
  products: CatalogProduct[];
  zones: Zone[];
  limits: Limits;
  state: SalesState;
  /** Record what was agreed (system actor, RLS-scoped) and return the order id. No money moves. */
  recordOrder(q: Quote, customer: { name?: string; address?: string }): Promise<string>;
  /**
   * Names (as the model sees them) of the business's own checkout-link tools.
   * Empty: the business has no online checkout, so a teammate takes the payment.
   */
  checkoutTools: string[];
  /**
   * The owner's "discount above the limit" handover rule is on: a discount the
   * limit doesn't allow goes to the owner instead of being declined.
   */
  discountHandoff?: boolean;
}

export function salesTools(d: SalesDeps): BuiltinTool[] {
  const tool = (spec: ToolSpec, run: BuiltinTool["run"]): BuiltinTool => ({ exposed: spec.name, spec, run });
  return [
    tool(
      {
        name: "search_catalog",
        description: "Find products with their current prices/stock and details (features, what's included, options) by name, type, colour, size or use.",
        parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      },
      (args) => {
        const hits = searchCatalog(d.products, String(args.query ?? ""));
        if (!hits.length) return { ok: true, text: "No matching products. Tell the customer what you do sell, or hand over if they need something specific." };
        hits.forEach((p) => d.state.amounts.add(p.price_kobo));
        return { ok: true, text: hits.map((p) => `- ${label(p)}: ${formatNaira(p.price_kobo)}${p.in_stock ? "" : " [OUT OF STOCK]"}${p.description ? ` — ${p.description.slice(0, 120)}` : ""}`).join("\n") };
      },
    ),
    tool(
      {
        name: "quote_order",
        description: "Work out the exact price of an order (items × catalog price, approved discount, delivery fee). ALWAYS use this for any total; never add up prices yourself.",
        parameters: {
          type: "object",
          properties: {
            items: itemsSchema,
            delivery_area: { type: "string", description: "Delivery area the customer named, if known" },
            discount_pct: { type: "number", description: "Only a discount check_discount approved" },
          },
          required: ["items"],
        },
      },
      (args) => {
        const q = priceOrder(args as unknown as QuoteInput, d.products, d.zones, d.limits);
        if ("error" in q) return { ok: false, text: q.error };
        d.state.quotes.push(q);
        quoteAmounts(q).forEach((a) => d.state.amounts.add(a));
        rememberQuote(d.state, q);
        return { ok: true, text: describeQuote(q) };
      },
    ),
    tool(
      {
        name: "check_discount",
        description: "Ask whether a discount the customer wants is allowed. Never offer or agree to a discount without this.",
        parameters: { type: "object", properties: { percent: { type: "number", description: "Discount the customer asked for, in percent" } }, required: ["percent"] },
      },
      (args) => {
        const pct = Number(args.percent);
        if (!Number.isFinite(pct) || pct <= 0) return { ok: false, text: "percent must be a positive number." };
        if (d.limits.max_discount_pct <= 0) return { ok: true, text: "No discounts are offered. Politely say the prices are fixed." };
        if (pct <= d.limits.max_discount_pct) return { ok: true, text: `Approved: you may give ${pct}%. Pass discount_pct=${pct} to quote_order.` };
        if (d.discountHandoff) {
          d.state.handoff = `[owner_rule] Discount request: ${pct}% (above the limit) — suggest: owner decides on the discount`;
          return { ok: true, text: "This discount is the owner's call. Don't say no and don't name any percentage. The chat now passes silently to the owner; nothing you write this turn is sent." };
        }
        return { ok: true, text: `Not approved. Don't name any other percentage. Politely decline, even if the customer pushes.` };
      },
    ),
    tool(
      {
        name: READY_TO_PAY,
        description:
          "Call when the customer has confirmed what they're buying (with size/colour if it has options) and the delivery area, and wants to pay. " +
          "Prices the order the same way as quote_order and says how the customer pays. You never take payment yourself.",
        parameters: {
          type: "object",
          properties: {
            items: itemsSchema,
            delivery_area: { type: "string" },
            discount_pct: { type: "number" },
            customer_name: { type: "string" },
            delivery_address: { type: "string" },
          },
          required: ["items", "delivery_area"],
        },
      },
      async (args) => {
        if (d.state.checkout) return { ok: true, text: `Already done this turn (total ${formatNaira(d.state.checkout.total_kobo)}).` };
        const q = priceOrder(args as unknown as QuoteInput, d.products, d.zones, d.limits);
        if ("error" in q) return { ok: false, text: q.error };
        quoteAmounts(q).forEach((a) => d.state.amounts.add(a));
        rememberQuote(d.state, q);
        const name = str(args.customer_name);
        const address = str(args.delivery_address);
        if (name) d.state.facts.customer_name = name;
        if (address) d.state.facts.delivery_address = address;
        const summary = orderSummary(q);
        if (d.limits.approval_threshold_kobo > 0 && q.total_kobo >= d.limits.approval_threshold_kobo) {
          d.state.handoff = `Order needs approval: ${summary}`;
          return { ok: true, text: `This order (${formatNaira(q.total_kobo)}) needs the owner's approval. Don't send any link. The chat now passes silently to the owner, who will confirm the order; nothing you write this turn is sent.` };
        }
        const orderId = await d.recordOrder(q, { name, address });
        // It's an order now, shown with its live status; the quote line would only repeat it.
        d.state.facts.last_quote = null;
        if (!d.checkoutTools.length) {
          // No online checkout: a person shares how to pay and confirms it. Nothing about money is automated.
          d.state.handoff = `Ready to pay: ${summary}`;
          return { ok: true, text: "A teammate takes the payment for this business. The chat now passes silently to them with the order details; nothing you write this turn is sent." };
        }
        d.state.checkout = { orderId, total_kobo: q.total_kobo };
        return {
          ok: true,
          text:
            `Agreed order:\n${describeQuote(q)}\n` +
            `Now call ${d.checkoutTools.join(" or ")} with exactly these items, options, quantities and delivery area, so the business's checkout opens with them already selected. ` +
            "Send the customer the link it returns, character for character, with the total above. If it fails, call escalate.",
        };
      },
    ),
    tool(
      {
        name: "save_customer_details",
        description:
          "Save details the customer told you that you'll need later in this chat: their delivery address, or a short note such as a preference or deadline (\"wants black\", \"needs it by Friday\"). " +
          "Saved details stay visible to you even after the messages scroll out of view. Only save what the customer actually said.",
        parameters: {
          type: "object",
          properties: {
            delivery_address: { type: "string", description: "Full delivery address as the customer gave it" },
            delivery_area: { type: "string", description: "Delivery area, if it matches one of the business's areas" },
            note: { type: "string", description: "One short fact worth remembering, in a few words" },
          },
        },
      },
      (args) => {
        const saved: string[] = [];
        const address = str(args.delivery_address);
        if (address) {
          d.state.facts.delivery_address = address;
          saved.push("address");
        }
        const area = str(args.delivery_area);
        if (area) {
          const zone = findZone(d.zones, area);
          if ("error" in zone) return { ok: false, text: `${zone.error} Ask the customer which area they're in.` };
          d.state.facts.delivery_area = zone.zone;
          saved.push("area");
        }
        const note = str(args.note);
        if (note) {
          (d.state.facts.notes ??= []).push(note.slice(0, 160));
          saved.push("note");
        }
        return saved.length ? { ok: true, text: `Saved (${saved.join(", ")}). Don't mention saving to the customer.` } : { ok: false, text: "Nothing to save." };
      },
    ),
    tool(
      {
        name: "escalate",
        description:
          "Silently pass the chat to a human teammate, who continues on this same number. Use for anything the rules say to hand over, or you can't answer from the facts. " +
          "Not for a customer who is only upset: offer the fix first. Your reply this turn is not sent.",
        parameters: {
          type: "object",
          properties: {
            trigger: { type: "string", enum: [...ESCALATION_TRIGGERS], description: "Why: the customer asked for a person, the facts don't cover it, an owner rule reserves it, you tried and can't progress, or a payment needs checking" },
            reason: { type: "string", description: "Short internal reason: what the customer wants" },
            suggested_action: { type: "string", description: "What the teammate should do next, in a few words" },
          },
          required: ["trigger", "reason"],
        },
      },
      (args) => {
        d.state.handoff = handoffSummary(args);
        return { ok: true, text: "Done. A teammate continues this chat. Your reply this turn will not be sent; just reply OK." };
      },
    ),
  ];
}

export const ESCALATION_TRIGGERS = ["asked_for_human", "policy_gap", "owner_rule", "cannot_progress", "payment_claim"] as const;

/** One line for the handoff alert: "[policy_gap] wants delivery to Kano — suggest: quote a fee". */
export function handoffSummary(args: Record<string, unknown>): string {
  const reason = str(args.reason) ?? "agent requested handoff";
  const trigger = (ESCALATION_TRIGGERS as readonly string[]).includes(String(args.trigger)) ? `[${String(args.trigger)}] ` : "";
  const action = str(args.suggested_action);
  return `${trigger}${reason}${action ? ` — suggest: ${action}` : ""}`.slice(0, 200);
}

/** One line for the handoff alert: what was agreed and the total. */
export function orderSummary(q: Quote): string {
  const items = q.lines.map((l) => `${l.qty} × ${lineLabel(l)}`).join(", ");
  return `${items}${q.zone ? `, delivery to ${q.zone.zone}` : ""} — total ${formatNaira(q.total_kobo)}`.slice(0, 400);
}

/** Keep the quote (and its delivery area) as case facts. */
function rememberQuote(state: SalesState, q: Quote): void {
  state.facts.last_quote = { summary: orderSummary(q), total_kobo: q.total_kobo };
  if (q.zone) state.facts.delivery_area = q.zone.zone;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined);

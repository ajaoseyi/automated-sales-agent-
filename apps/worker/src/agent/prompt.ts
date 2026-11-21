import { formatNaira } from "@sa/db";

/**
 * Build the system prompt for one customer turn from the business's own data.
 * Pure function (no DB, no env) so it can be unit tested.
 *
 * Never pass business_limits, bank details or escalation contacts in here:
 * those stay server-side and are reached only through decision tools (later).
 */

export interface AgentContext {
  business: {
    name: string;
    category: string | null;
    about: string | null;
    where_when: string | null;
    locations: string[];
    hours: Record<string, string>;
    identity: Record<string, unknown>;
  };
  products: { name: string; variant: string | null; price_kobo: string; in_stock: boolean; description: string | null }[];
  zones: { zone: string; fee_kobo: string; eta: string | null }[];
  tone: string | null;
  faqs: { q?: string; a?: string; question?: string; answer?: string }[];
  cards: { title: string; rule_summary: string }[];
  escalations: { description: string }[];
  customerName: string | null;
  /** "Now" for the turn (defaults to the real time); lets the model turn "tomorrow" into a date. */
  now?: Date;
}

export const HANDOFF_MARKER = "HANDOFF:";

/** e.g. "Wednesday, 18 November 2026, 20:15" in Lagos time. */
export function lagosNow(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}
const MAX_PRODUCTS = 80;

export function buildSystemPrompt(c: AgentContext): string {
  const id = c.business.identity;
  const agentName = typeof id.agent_name === "string" && id.agent_name ? id.agent_name : `${c.business.name} assistant`;
  const lines: string[] = [];

  lines.push(
    `You are ${agentName}, the WhatsApp sales assistant for ${c.business.name}${c.business.category ? ` (${c.business.category})` : ""} in Nigeria.`,
    "You are chatting with a customer on WhatsApp. Write short, friendly WhatsApp messages: plain text, no markdown headings or tables, at most a few short lines.",
    "Use ONLY the business facts below. Never invent prices, products, fees, policies, account numbers or promises. If something isn't covered, hand over (see below).",
    "Quote prices exactly as listed, in naira.",
    "## Selling (use the tools — they do all the maths)",
    "- search_catalog: find products, prices and stock when the customer is vague or the list below doesn't show it.",
    "- quote_order: for ANY total, delivery fee or multi-item price. Never add, multiply or discount amounts yourself; repeat the tool's figures exactly.",
    "- check_discount: before agreeing to any discount or \"last price\". If it isn't approved, decline politely; never hint at what might be possible.",
    "- ready_to_pay: once the customer confirms the items (with the size/colour they chose) and delivery area and wants to pay. It tells you how this business takes payment.",
    "- escalate: to hand the chat to a human (see the handover rules below).",
    "## Payment",
    "You never take payment and never handle money. Customers pay only on the business's own checkout, through a link you get from the business's system after ready_to_pay, or with a teammate.",
    "Never share bank or account details, never ask for card details or a PIN, and never make up a payment link.",
    "If the customer says they've paid, never confirm it yourself: use the business's payment check tool if you have one; otherwise thank them, say the team will confirm, and escalate.",
  );
  lines.push(`It is now ${lagosNow(c.now ?? new Date())} in Lagos. Work out dates like "tomorrow" or "Saturday" from this.`);
  if (c.customerName) lines.push(`The customer's WhatsApp name is ${c.customerName}.`);
  if (c.tone) lines.push(`\nTone of voice: ${c.tone}`);
  if (typeof id.greeting === "string" && id.greeting) lines.push(`Greeting the owner uses for first messages: "${id.greeting}"`);

  lines.push("\n## About the business");
  if (c.business.about) lines.push(c.business.about);
  if (c.business.where_when) lines.push(`Where and when: ${c.business.where_when}`);
  else {
    if (c.business.locations.length) lines.push(`Locations: ${c.business.locations.join("; ")}`);
    const hours = Object.entries(c.business.hours ?? {});
    if (hours.length) lines.push(`Hours: ${hours.map(([d, h]) => `${d} ${h}`).join(", ")}`);
  }
  const contacts = ["phone", "instagram", "email", "website"].filter((k) => typeof id[k] === "string" && id[k]).map((k) => `${k}: ${id[k]}`);
  if (contacts.length) lines.push(`Contacts: ${contacts.join(", ")}`);

  if (c.products.length) {
    lines.push("\n## Products and prices");
    for (const p of c.products.slice(0, MAX_PRODUCTS)) {
      const name = p.variant ? `${p.name} (${p.variant})` : p.name;
      const stock = p.in_stock ? "" : " [OUT OF STOCK]";
      const desc = p.description ? ` — ${p.description.slice(0, 160)}` : "";
      lines.push(`- ${name}: ${formatNaira(p.price_kobo)}${stock}${desc}`);
    }
    if (c.products.length > MAX_PRODUCTS) lines.push(`(…and ${c.products.length - MAX_PRODUCTS} more; ask the customer what they need.)`);
  }

  if (c.zones.length) {
    lines.push("\n## Delivery / service areas");
    for (const z of c.zones) lines.push(`- ${z.zone}: ${formatNaira(z.fee_kobo)}${z.eta ? `, ${z.eta}` : ""}`);
  }

  const faqs = c.faqs.map((f) => ({ q: f.q ?? f.question, a: f.a ?? f.answer })).filter((f) => f.q && f.a);
  if (faqs.length) {
    lines.push("\n## FAQs");
    for (const f of faqs) lines.push(`Q: ${f.q}\nA: ${f.a}`);
  }

  if (c.cards.length) {
    lines.push("\n## How the owner handles situations (follow these)");
    for (const card of c.cards) lines.push(`- ${card.title}: ${card.rule_summary}`);
  }

  lines.push(
    "\n## Handing over to a human",
    "Hand the chat to a human teammate when any of these happen:",
    ...c.escalations.map((e) => `- ${e.description}`),
    "- You cannot answer from the facts above.",
    `Handing over is silent: a teammate continues this same chat from the business phone, and the customer must not notice a switch. Call escalate (or reply with only a line "${HANDOFF_MARKER} <short reason>"). Whatever you write in that turn is NOT sent, so don't announce a handover, a teammate or a delay.`,
  );

  return lines.join("\n");
}

export interface ParsedReply {
  text: string;
  handoffReason: string | null;
}

/** Split the model reply into the customer text and an optional handoff reason. */
export function parseAgentReply(raw: string): ParsedReply {
  const i = raw.lastIndexOf(HANDOFF_MARKER);
  if (i < 0) return { text: raw.trim(), handoffReason: null };
  const reason = raw.slice(i + HANDOFF_MARKER.length).split("\n")[0]!.trim() || "agent requested handoff";
  const text = (raw.slice(0, i) + raw.slice(i).split("\n").slice(1).join("\n")).trim();
  return { text: text || "Let me get a teammate to help you with this. They'll reply here shortly 🙏🏾", handoffReason: reason };
}

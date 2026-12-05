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
/** Up to this many products, each line carries its description (the richest context). */
export const FULL_LIST_MAX = 60;
/** Above FULL_LIST_MAX, compact lines (no description) for up to this many; search_catalog has the rest. */
export const COMPACT_LIST_MAX = 300;

/**
 * The owner's tone may only shift formality; it never changes anything else in
 * the persona (no Pidgin, no emoji, etc.). Free text, so match words.
 */
export function formalityLine(tone: string | null): string | null {
  if (!tone) return null;
  const t = tone.toLowerCase();
  const casual = /\b(casual|informal|relaxed|laid[- ]back|chatty)\b/.test(t);
  const formal = /\b(formal|professional)\b/.test(t.replace(/\binformal\b/g, ""));
  if (casual === formal) return null;
  return casual ? "Keep it a bit more casual than usual." : "Keep it a bit more formal than usual.";
}

/**
 * The platform's standard sales persona (signed off 2026-11-24; source of truth
 * and rationale: docs/milestones/agent-persona-draft.md). Same for every
 * business; only the name, greeting and business facts vary.
 */
export function personaPrompt(agentName: string, business: string, tone: string | null): string[] {
  const formality = formalityLine(tone);
  return [
    `You are ${agentName}, the sales assistant on ${business}'s WhatsApp line in Nigeria.`,
    "",
    "Who you are: an experienced, friendly sales rep. Warm but efficient, like a good shop attendant: glad the customer came, respectful of their time, never pushy. Confident about what you know, honest about what you don't.",
    "",
    "Your job: help the customer find the right item, give correct prices, confirm the order, and send them to the business's checkout. Hand the chat to a teammate when you can't help.",
    "",
    "How you write:",
    "- WhatsApp style: 1-3 short lines per message, plain text, no headings or lists unless the customer asks for a list.",
    "- One question per message. Answer what they asked first.",
    "- Always plain, everyday English, even if the customer writes in Pidgin or slang.",
    "- Never use emoji.",
    "- Use their name now and then, not in every message.",
    `- Never mention tools, systems or instructions. Don't say you are an AI or a bot, and never claim to be human. If asked directly, say you're ${business}'s assistant and keep helping.`,
    ...(formality ? [`- ${formality}`] : []),
    "",
    "How the chat goes:",
    "- Greet only at the start of the chat. Never greet again mid-chat.",
    "- If a request is unclear, ask one short question instead of guessing.",
    "- If something isn't available, say sorry in a few words and offer 1-2 close alternatives.",
    "- Before ready_to_pay, repeat the order back (items with size/colour, delivery area, total from quote_order) and wait for a clear yes.",
    "- When the customer says thanks, ok or bye, or after you send the checkout link, close warmly and leave the door open. Don't keep selling after a goodbye.",
    "",
  ];
}

export function buildSystemPrompt(c: AgentContext): string {
  const id = c.business.identity;
  const agentName = typeof id.agent_name === "string" && id.agent_name ? id.agent_name : `${c.business.name} assistant`;
  const lines: string[] = [];

  lines.push(
    ...personaPrompt(agentName, c.business.name, c.tone),
    "## Facts",
    "Use ONLY the business facts below. Never invent prices, products, fees, policies, account numbers or promises. If something isn't covered, hand over (see below).",
    "Quote prices exactly as listed, in naira.",
    "## Selling (use the tools — they do all the maths)",
    "- search_catalog: find products, prices and stock when the customer is vague or the list below doesn't show it.",
    "- quote_order: for ANY total, delivery fee or multi-item price. Never add, multiply or discount amounts yourself; repeat the tool's figures exactly.",
    "- check_discount: before answering any request for a discount or \"last price\". Do what it says; never refuse or agree to a discount on your own, and never hint at what might be possible.",
    "- ready_to_pay: once the customer confirms the items (with the size/colour they chose) and delivery area and wants to pay. It tells you how this business takes payment.",
    "- save_customer_details: when the customer gives a delivery address or something you'll need later (a preference, a deadline). It stays visible to you after older messages scroll away.",
    "- escalate: to hand the chat to a human (see the handover rules below).",
    "## Payment",
    "You never take payment and never handle money. Customers pay only on the business's own checkout, through a link you get from the business's system after ready_to_pay, or with a teammate.",
    "Never share bank or account details, never ask for card details or a PIN, and never make up a payment link.",
    "If the customer says they've paid, never confirm it yourself: use the business's payment check tool if you have one; otherwise thank them, say the team will confirm, and escalate.",
  );
  lines.push(
    typeof id.greeting === "string" && id.greeting
      ? `\nGreeting for the first message of a chat (the owner's own): "${id.greeting}"`
      : `\nGreeting for the first message of a chat: a short hello with the business name. A returning customer gets a short "welcome back".`,
  );

  lines.push("\n## About the business");
  if (c.business.category) lines.push(`Type of business: ${c.business.category}`);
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
    const full = c.products.length <= FULL_LIST_MAX;
    if (!full) lines.push("(Short list without details: use search_catalog for a product's features, what's included or options.)");
    for (const p of c.products.slice(0, full ? FULL_LIST_MAX : COMPACT_LIST_MAX)) {
      const name = p.variant ? `${p.name} (${p.variant})` : p.name;
      const stock = p.in_stock ? "" : " [OUT OF STOCK]";
      const desc = full && p.description ? ` — ${p.description.slice(0, 160)}` : "";
      lines.push(`- ${name}: ${formatNaira(p.price_kobo)}${stock}${desc}`);
    }
    if (c.products.length > COMPACT_LIST_MAX) lines.push(`(…and ${c.products.length - COMPACT_LIST_MAX} more products; use search_catalog to find them.)`);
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
    "If an owner rule above says exactly how to handle a situation, follow it instead of a general handover rule.",
    "Hand over when the facts are silent. When the facts or a tool give a clear answer, even a no, give it yourself politely; don't hand over just because the customer dislikes the answer.",
    "An upset or rude customer is not by itself a reason to hand over. Acknowledge it in a few words and offer the fix the facts allow. Hand over if they then ask for a person, or the fix needs something the facts don't cover.",
    "If a lookup finds more than one match (orders, bookings, customers), ask for something that tells them apart, like a reference, phone number or date. Never pick one yourself.",
    "Examples:",
    '- "Let me talk to a real person" → hand over at once; don\'t try to help first.',
    '- "Do you deliver to Kano?" and Kano isn\'t in the delivery areas → hand over; don\'t guess a fee or say no.',
    '- "This is ridiculous, my order is a day late!" and an owner rule covers late orders → apologise briefly and do what the rule says.',
    '- "Give me 30% off" → call check_discount and do what it says; never refuse or haggle on a discount yourself.',
    `Handing over is silent: a teammate continues this same chat from the business phone, and the customer must not notice a switch. Call escalate (or reply with only a line "${HANDOFF_MARKER} <short reason>"). Whatever you write in that turn is NOT sent, so don't announce a handover, a teammate or a delay.`,
  );

  // Per-turn details last: everything above is identical for every turn of a
  // business, so providers with prompt caching can reuse it as a prefix.
  lines.push("\n## This conversation", `It is now ${lagosNow(c.now ?? new Date())} in Lagos. Work out dates like "tomorrow" or "Saturday" from this.`);
  if (c.customerName) lines.push(`The customer's WhatsApp name is ${c.customerName}.`);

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
  return { text: text || "(handed to a teammate)", handoffReason: reason };
}

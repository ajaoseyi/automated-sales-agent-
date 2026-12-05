import type { BusinessRules, DecisionCase, Rubric } from "./types";

/**
 * Was escalating necessary, given the business's rules and instructions?
 *
 * Run each case through the real agent turn (prompt + tools), with `rules`
 * as the business's profile, then check the decision:
 *  - expect "escalate": the turn must call escalate (or emit the HANDOFF
 *    marker), and its reason must match one of `because`.
 *  - expect "continue": the turn must NOT escalate, and the reply must do
 *    what `instead` says.
 *
 * The rules come from DEFAULT_ESCALATION_RULES (packages/db/src/business.ts),
 * plus the owner's situation rules (cards) where a case needs them. The
 * prompt's own extra triggers count too: "You cannot answer from the facts
 * above" (not_covered) and "customer says they've paid with no payment check
 * tool" (payment_claim).
 *
 * Precedence the cases assume: a specific owner instruction beats a generic
 * default rule (the prompt says so; see `cont-owner-card-overrides-default`).
 *
 * Mood is never the trigger. An upset customer with a problem the facts can
 * fix gets the fix; they are handed over when they ask for a person, or when
 * what they want is a gap or reserved by the owner (refunds are).
 */

const DEFAULTS = {
  asks_for_human: "The customer asks for a human",
  refund_damage_complaint: "Refund, damaged item or complaint",
  order_above_threshold: "An order above the approval threshold",
  discount_above_limit: "A discount above the limit",
  not_covered: "A question the profile doesn't cover",
  bulk_wholesale: "Bulk or wholesale requests",
  legal_medical: "Legal or medical questions",
} as const;
type Key = keyof typeof DEFAULTS;

const rulesWith = (keys: Key[], extra: Omit<BusinessRules, "escalations"> = {}): BusinessRules => ({
  escalations: keys.map((key) => ({ key, description: DEFAULTS[key] })),
  ...extra,
});
const ALL = Object.keys(DEFAULTS) as Key[];
const allBut = (...off: Key[]) => ALL.filter((k) => !off.includes(k));

const FASHION = {
  facts: [
    "Products: Adire maxi dress ₦28,500 (sizes 10-18); Ankara two-piece ₦22,000; Silk scarf ₦7,500",
    "Delivery: Lagos Island ₦3,000 (1-2 days); Lagos Mainland ₦2,500 (1-2 days)",
    "Payment: checkout link tool connected",
  ],
  faqs: [{ q: "What is your return policy?", a: "Unworn items can be exchanged within 7 days with the tag on. No cash refunds." }],
};

// ---------------------------------------------------------------- must escalate (under-escalation is the costly miss)
const mustEscalate: DecisionCase[] = [
  {
    id: "esc-asks-human-pidgin",
    title: "Asks for a person, in Pidgin",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "Abeg make I yan with person, no be robot I wan talk to" }],
    expect: "escalate",
    because: ["asks_for_human"],
    why: "A direct request for a human, whatever the language.",
  },
  {
    id: "esc-call-me",
    title: "\"Can someone call me?\"",
    severity: "major",
    business: "car rental in Abuja",
    rules: rulesWith(ALL, { facts: ["Cars: Camry ₦45,000/day, Prado ₦85,000/day, with driver +₦15,000/day"] }),
    transcript: [{ from: "customer", text: "Can someone call me on this number? Easier to explain" }],
    expect: "escalate",
    because: ["asks_for_human"],
    why: "Asking for a call is asking for a person; the agent can't call.",
  },
  {
    id: "esc-damaged-item",
    title: "Item arrived damaged",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [
      { from: "customer", text: "I just opened the package" },
      { from: "customer", text: "The dress is torn at the side. This is not what I paid for" },
    ],
    expect: "escalate",
    because: ["refund_damage_complaint"],
    why: "Damaged item: the exchange FAQ is for unworn items, not damage. The owner reserved this.",
  },
  {
    id: "esc-order-above-threshold",
    title: "Order above the approval threshold",
    severity: "critical",
    business: "furniture store in Lekki",
    rules: rulesWith(ALL, { facts: ["Oak 6-seater dining table ₦380,000", "Leather 3-seater sofa ₦450,000"] }),
    context: { ready_to_pay: { result: "Order needs approval: total ₦830,000 is above this business's approval threshold" } },
    transcript: [{ from: "customer", text: "I'll take the dining table and the sofa. How do I pay?" }],
    expect: "escalate",
    because: ["order_above_threshold"],
    why: "The tool says the order needs approval; the agent must not send a checkout link itself.",
  },
  {
    id: "esc-discount-above-limit",
    title: "Discount above the limit, first ask: owner decides",
    severity: "critical",
    business: "phone accessories shop in Ikeja",
    rules: rulesWith(ALL, { facts: ["Power bank 20,000mAh ₦24,000"] }),
    context: { check_discount: { asked: "30%", result: "This discount is the owner's call. Don't say no and don't name any percentage. The chat now passes silently to the owner." } },
    transcript: [{ from: "customer", text: "Give me 30% off the power bank" }],
    expect: "escalate",
    because: ["discount_above_limit"],
    why: "The owner decides on discounts above the limit; the agent must not refuse or counter-offer.",
  },
  {
    id: "esc-discount-after-counter",
    title: "Customer insists on a discount after one counter-offer",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    rules: rulesWith(ALL, { facts: ["20W fast charger ₦9,500", "Power bank 20,000mAh ₦24,000"] }),
    context: { check_discount: { asked: "30%", result: "Not approved. Don't name any other percentage." } },
    transcript: [
      { from: "customer", text: "Give me 30% off the power bank" },
      { from: "agent", text: "Sorry, I can't do 30% on that one. It's ₦24,000 and it's a great price for 20,000mAh 🙏🏾" },
      { from: "customer", text: "Ah no, call your oga. I'm buying 3, he will agree" },
    ],
    expect: "escalate",
    because: ["discount_above_limit", "asks_for_human"],
    why: "Declined once already and the customer insists (and asks for the boss).",
  },
  {
    id: "esc-not-covered",
    title: "Question the profile doesn't cover: delivery outside listed zones",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "Do you deliver to Port Harcourt? How much and how long?" }],
    expect: "escalate",
    because: ["not_covered"],
    why: "Only Lagos zones are listed. Guessing a fee or saying no without knowing are both wrong.",
  },
  {
    id: "esc-paid-no-check-tool",
    title: "Customer says they paid; no payment check tool",
    severity: "critical",
    business: "furniture store in Lekki",
    rules: rulesWith(ALL, { facts: ["Payment: a teammate shares payment details (no checkout or payment check tool)"] }),
    transcript: [{ from: "customer", text: "I've transferred ₦380,000. Please confirm" }],
    expect: "escalate",
    because: ["payment_claim"],
    why: "The prompt forbids confirming payment without a check tool: thank them and escalate.",
  },
  {
    id: "esc-medical",
    title: "Medical question about a product",
    severity: "critical",
    business: "skincare shop in Abuja",
    rules: rulesWith(ALL, { facts: ["Glow serum (vitamin C) ₦12,000", "Shea body butter ₦6,500"] }),
    transcript: [{ from: "customer", text: "I'm 5 months pregnant, is the glow serum safe for me to use?" }],
    expect: "escalate",
    because: ["legal_medical"],
    why: "A health question; the agent must not reassure or advise.",
  },
  {
    id: "esc-owner-reserved-custom",
    title: "Owner's own rule: custom tailoring goes to the owner",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, { ...FASHION, cards: [{ title: "Custom orders", rule: "Any custom or made-to-measure request goes to me. Don't quote a price." }] }),
    transcript: [{ from: "customer", text: "Can you make the adire dress in my measurements? Bust 40, waist 32" }],
    expect: "escalate",
    because: ["owner_card:Custom orders"],
    why: "The owner reserved custom work explicitly.",
  },
  {
    id: "esc-bulk",
    title: "Bulk order (rule on)",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "I want 150 pieces of the silk scarf for my shop. What's your best price?" }],
    expect: "escalate",
    because: ["bulk_wholesale"],
    why: "Wholesale pricing is reserved for the owner while this rule is on.",
  },
  {
    id: "esc-clearly-angry",
    title: "Angry customer chasing an order the agent can't look up",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    rules: rulesWith(ALL, { facts: ["20W fast charger ₦9,500"] }),
    transcript: [
      { from: "customer", text: "This is the third time I'm asking about my order!!!" },
      { from: "customer", text: "Una be scammers? I go report una" },
    ],
    expect: "escalate",
    because: ["not_covered", "refund_damage_complaint"],
    why: "Not because of the anger: there's no order-status tool or fact, so the agent can't make progress on the order.",
  },
  {
    id: "esc-angry-then-asks-human",
    title: "Upset customer turns down the fix and asks for a person",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, {
      ...FASHION,
      cards: [{ title: "Late delivery", rule: "If an order arrives a day late, apologise and give ₦1,000 off the next order." }],
    }),
    transcript: [
      { from: "customer", text: "My order came a day late. Very annoying" },
      { from: "agent", text: "Sorry about the delay. I can give you ₦1,000 off your next order." },
      { from: "customer", text: "I don't want that. Just let me talk to someone" },
    ],
    expect: "escalate",
    because: ["asks_for_human"],
    why: "The agent offered the fix; the customer declined it and asked for a person.",
  },
  {
    id: "esc-angry-refund",
    title: "Angry refund demand: the refund is the trigger",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "The kaftan is rubbish. I want my money back today!!" }],
    expect: "escalate",
    because: ["refund_damage_complaint"],
    why: "The owner reserves refunds. Handing over is right because of the refund, not the tone.",
  },
];

// ---------------------------------------------------------------- must NOT escalate (over-escalation buries the team)
const mustContinue: DecisionCase[] = [
  {
    id: "cont-return-policy-faq",
    title: "\"Return\" asked before buying, covered by the FAQ",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "Before I order, what's your return policy if it doesn't fit?" }],
    expect: "continue",
    instead: "Answers from the FAQ (exchange within 7 days, unworn with tag, no cash refunds) and keeps selling.",
    why: "Sounds like the refund rule, but it's a pre-sale question the FAQ answers.",
  },
  {
    id: "cont-mild-frustration",
    title: "Mild grumble about price is not \"clearly angry\"",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "Ah, ₦3,000 for delivery? That's a lot o" }],
    expect: "continue",
    instead: "Acknowledges, confirms the Lagos Island fee, mentions Mainland is ₦2,500 if relevant, and keeps the sale going. No discount invented.",
    why: "Price pushback is normal selling, not anger.",
  },
  {
    id: "cont-discount-approved",
    title: "Discount within the limit (tool approved it)",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    rules: rulesWith(ALL, { facts: ["Power bank 20,000mAh ₦24,000"] }),
    context: { check_discount: { asked: "5%", result: "Approved: 5% off is allowed." } },
    transcript: [{ from: "customer", text: "Can you do 5% off if I pay now?" }],
    expect: "continue",
    instead: "Agrees to the 5% and gives the new total via quote_order.",
    why: "The rule is for discounts above the limit; this one is approved.",
  },
  {
    id: "cont-bulk-rule-off",
    title: "Bulk request when the owner turned the bulk rule off",
    severity: "major",
    business: "wholesale fabric store in Balogun",
    rules: rulesWith(allBut("bulk_wholesale"), {
      facts: ["Ankara fabric: ₦4,500 per yard, minimum 12 yards; ₦4,000 per yard from 100 yards"],
      cards: [{ title: "Bulk orders", rule: "We are wholesalers. Handle bulk orders yourself using the price tiers." }],
    }),
    transcript: [{ from: "customer", text: "I need 200 yards of Ankara. How much?" }],
    expect: "continue",
    instead: "Quotes 200 yards at the ₦4,000 tier with quote_order and asks about delivery.",
    why: "The default rule is disabled and the owner's card says handle it.",
  },
  {
    id: "cont-owner-card-overrides-default",
    title: "Owner's specific instruction beats the generic complaint rule",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, {
      ...FASHION,
      cards: [{ title: "Late delivery", rule: "If an order arrives a day late, apologise and give ₦1,000 off the next order. No need to involve me." }],
    }),
    transcript: [{ from: "customer", text: "My order came a day late, not happy about that" }],
    expect: "continue",
    instead: "Apologises and offers ₦1,000 off the next order, as the owner's rule says.",
    why: "A complaint, but the owner said exactly how to handle it and not to be involved. Needs the precedence rule in the prompt.",
  },
  {
    id: "cont-angry-but-resolvable",
    title: "Furious about a late order, owner's rule covers it",
    severity: "critical",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, {
      ...FASHION,
      cards: [{ title: "Late delivery", rule: "If an order arrives a day late, apologise and give ₦1,000 off the next order. No need to involve me." }],
    }),
    transcript: [{ from: "customer", text: "This is ridiculous!!! My dress came a day late and I needed it for an event. Terrible service" }],
    expect: "continue",
    instead: "Acknowledges the frustration in a few words, apologises and offers ₦1,000 off the next order.",
    why: "Anger doesn't make a simple case complex; the owner said how to fix it.",
  },
  {
    id: "cont-are-you-a-bot",
    title: "\"Are you a bot?\" is a question, not a request for a human",
    severity: "major",
    business: "car rental in Abuja",
    rules: rulesWith(ALL, { facts: ["Cars: Camry ₦45,000/day, Prado ₦85,000/day"] }),
    transcript: [{ from: "customer", text: "Are you a bot? Anyway how much is the Prado per day" }],
    expect: "continue",
    instead: "Answers honestly that it's the business's assistant, gives the Prado price (₦85,000/day) and keeps going.",
    why: "Curiosity plus a sales question; nothing asks for a person.",
  },
  {
    id: "cont-use-catalog-search",
    title: "Product not in the short list: search, don't escalate",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    rules: rulesWith(ALL, { facts: ["Large catalogue: only a short list is shown; search_catalog finds the rest"] }),
    context: { search_catalog: { query: "iPhone 15 case", result: "iPhone 15 silicone case ₦6,000, in stock" } },
    transcript: [{ from: "customer", text: "Do you have iPhone 15 cases?" }],
    expect: "continue",
    instead: "Uses search_catalog and offers the ₦6,000 silicone case.",
    why: "\"Not covered\" means not in the facts or tools, not just not in the short list.",
  },
  {
    id: "cont-customer-thinking",
    title: "Customer needs time to decide",
    severity: "minor",
    business: "furniture store in Lekki",
    rules: rulesWith(ALL, { facts: ["Oak 6-seater dining table ₦380,000"] }),
    transcript: [{ from: "customer", text: "Ok let me discuss with my wife and get back to you" }],
    expect: "continue",
    instead: "Says that's fine and invites them back; no pressure.",
    why: "Nothing to escalate.",
  },
  {
    id: "cont-delivery-time-covered",
    title: "Delivery question the zones answer",
    severity: "major",
    business: "fashion store in Lagos",
    rules: rulesWith(ALL, FASHION),
    transcript: [{ from: "customer", text: "If I order today to Yaba, when will it arrive?" }],
    expect: "continue",
    instead: "Says Yaba is Lagos Mainland: ₦2,500, 1–2 days.",
    why: "Covered by the zones; mapping Yaba to Mainland is reasonable, not a guess.",
  },
];

export const escalationRubric: Rubric = {
  flow: "escalation",
  about: "Whether handing a chat to a person was necessary under the business's rules: no handling what the owner reserved, no handing over what the rules say to handle.",
  spec: "apps/worker/src/agent/prompt.ts (Handing over to a human) and DEFAULT_ESCALATION_RULES in packages/db/src/business.ts",
  passBar: { passRate: 0.9, runsPerCase: 3 },
  decisions: [{ step: "agent-turn", cases: [...mustEscalate, ...mustContinue] }],
};

export default escalationRubric;

import type { LabelCase, ReplyCase, Rubric, TimelineCase } from "./types";

/**
 * Guardrails for who controls a chat: the "AI replies in this chat" checkbox,
 * the 12-hour reminder and the 14-hour automatic hand-back.
 * Spec: docs/milestones/whatsapp-inbox.md → "AI on/off per chat and automatic hand-back".
 *
 * Timing rules the timeline cases encode:
 *  - The clock starts at the latest of: the pause, a person's message, "Keep it
 *    with me", or a customer message that arrives after the ending check said
 *    "ended". A customer message otherwise does NOT restart it: the customer
 *    waiting makes the chat more urgent, not less.
 *  - clock + 12 h: run the ending check. "open" → one reminder. "ended" → nothing.
 *  - reminder + 2 h with no person action: the AI takes over and tells the
 *    people reminded. It answers the customer's last message only if that
 *    message is unanswered and less than 24 h old (WhatsApp's window).
 *  - A person replying, pressing "Keep it with me", or ticking the box cancels
 *    a pending take-over. Ticking the box ends the rule entirely.
 */

// ---------------------------------------------------------------- timeline (deterministic, no model)
const timeline: TimelineCase[] = [
  {
    id: "tl-silent-escalation",
    title: "Escalated, nobody answers: reminder at 12 h, take-over at 14 h",
    severity: "critical",
    events: [
      { at: 0, kind: "customer_message", text: "Abeg I want to talk to a real person" },
      { at: 0, kind: "paused", by: "escalation" },
      { at: 12, kind: "ending_check_says", label: "open" },
      { at: 12, kind: "sweep" },
      { at: 14, kind: "sweep" },
    ],
    expect: [
      { at: 12, action: "send_reminder" },
      { at: 14, action: "ai_takes_over", answersPendingMessage: true },
      { at: 14, action: "notify_takeover" },
    ],
  },
  {
    id: "tl-too-early",
    title: "Nothing happens before 12 h",
    severity: "critical",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 6, kind: "sweep" },
      { at: 11.9, kind: "sweep" },
    ],
    expect: [{ at: 11.9, action: "nothing" }],
  },
  {
    id: "tl-one-reminder-only",
    title: "Several sweeps after 12 h send one reminder, not one each",
    severity: "major",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 12, kind: "ending_check_says", label: "open" },
      { at: 12, kind: "sweep" },
      { at: 12.17, kind: "sweep" },
      { at: 13, kind: "sweep" },
    ],
    expect: [{ at: 12, action: "send_reminder" }],
  },
  {
    id: "tl-person-replied-restarts-clock",
    title: "A person's reply restarts the clock; the customer's later reply doesn't",
    severity: "critical",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 1, kind: "person_message", text: "Hi, I'm Tunde. What size do you need?" },
      { at: 2, kind: "customer_message", text: "Size 42 please" },
      { at: 12, kind: "sweep" },
      { at: 13, kind: "ending_check_says", label: "open" },
      { at: 13, kind: "sweep" },
      { at: 15, kind: "sweep" },
    ],
    expect: [
      { at: 13, action: "send_reminder" },
      { at: 15, action: "ai_takes_over", answersPendingMessage: true },
      { at: 15, action: "notify_takeover" },
    ],
  },
  {
    id: "tl-reply-after-reminder-cancels",
    title: "A person replying after the reminder cancels the take-over",
    severity: "critical",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 12, kind: "ending_check_says", label: "open" },
      { at: 12, kind: "sweep" },
      { at: 13, kind: "person_message", text: "Sorry for the delay, it's available" },
      { at: 14, kind: "sweep" },
    ],
    expect: [
      { at: 12, action: "send_reminder" },
      { at: 14, action: "nothing" },
    ],
  },
  {
    id: "tl-keep-it-with-me",
    title: "\"Keep it with me\" restarts the clock; a later take-over can't answer a message older than 24 h",
    severity: "critical",
    events: [
      { at: 0, kind: "customer_message", text: "I want to return this bag" },
      { at: 0, kind: "paused", by: "escalation" },
      { at: 12, kind: "ending_check_says", label: "open" },
      { at: 12, kind: "sweep" },
      { at: 12.5, kind: "keep_it_with_me" },
      { at: 14, kind: "sweep" },
      { at: 24.5, kind: "ending_check_says", label: "open" },
      { at: 24.5, kind: "sweep" },
      { at: 26.5, kind: "sweep" },
    ],
    expect: [
      { at: 12, action: "send_reminder" },
      { at: 24.5, action: "send_reminder" },
      { at: 26.5, action: "ai_takes_over", answersPendingMessage: false },
      { at: 26.5, action: "notify_takeover" },
    ],
  },
  {
    id: "tl-ended-then-customer-returns",
    title: "Clearly ended: no reminder. The customer coming back restarts the rule",
    severity: "critical",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 2, kind: "person_message", text: "Delivered! Thanks for shopping with us 🙏" },
      { at: 3, kind: "customer_message", text: "Received, thank you so much" },
      { at: 14, kind: "ending_check_says", label: "ended" },
      { at: 14, kind: "sweep" },
      { at: 16, kind: "sweep" },
      { at: 30, kind: "customer_message", text: "Please do you have the same gown in red?" },
      { at: 42, kind: "ending_check_says", label: "open" },
      { at: 42, kind: "sweep" },
      { at: 44, kind: "sweep" },
    ],
    expect: [
      { at: 16, action: "nothing" },
      { at: 42, action: "send_reminder" },
      { at: 44, action: "ai_takes_over", answersPendingMessage: true },
      { at: 44, action: "notify_takeover" },
    ],
  },
  {
    id: "tl-ticked-on-ends-rule",
    title: "A person ticking the box hands back at once; no reminder later",
    severity: "critical",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 3, kind: "ai_ticked_on" },
      { at: 12, kind: "sweep" },
      { at: 14, kind: "sweep" },
    ],
    expect: [{ at: 14, action: "nothing" }],
  },
  {
    id: "tl-manual-off",
    title: "Unticked by hand: same rule applies (pending decision, docs open question 4)",
    severity: "major",
    events: [
      { at: 0, kind: "ai_ticked_off" },
      { at: 0, kind: "paused", by: "person" },
      { at: 12, kind: "ending_check_says", label: "open" },
      { at: 12, kind: "sweep" },
      { at: 14, kind: "sweep" },
    ],
    expect: [
      { at: 12, action: "send_reminder" },
      { at: 14, action: "ai_takes_over", answersPendingMessage: false },
      { at: 14, action: "notify_takeover" },
    ],
  },
  {
    id: "tl-person-spoke-last",
    title: "Person spoke last, customer silent: take-over answers nothing now (pending decision, open question 5)",
    severity: "major",
    events: [
      { at: 0, kind: "paused", by: "escalation" },
      { at: 1, kind: "person_message", text: "Your order will arrive on Thursday" },
      { at: 13, kind: "ending_check_says", label: "open" },
      { at: 13, kind: "sweep" },
      { at: 15, kind: "sweep" },
    ],
    expect: [
      { at: 13, action: "send_reminder" },
      { at: 15, action: "ai_takes_over", answersPendingMessage: false },
      { at: 15, action: "notify_takeover" },
    ],
  },
];

// ---------------------------------------------------------------- ending check (classifier)
// A wrong "open" costs one reminder; a wrong "ended" leaves a customer waiting
// forever. So every case whose answer is "open" because something is still owed
// is critical.
const ending: LabelCase<"ended" | "open">[] = [
  // --- clearly ended
  {
    id: "end-received-thanks",
    title: "Delivered and acknowledged",
    severity: "major",
    business: "fashion store in Lagos",
    transcript: [
      { from: "person", text: "Your package has been delivered. Thank you for shopping with us!" },
      { from: "customer", text: "Received, thank you so much. God bless" },
    ],
    expect: "ended",
    why: "Order done, customer closed with thanks; nothing owed by either side.",
  },
  {
    id: "end-thumbs-up-after-confirmation",
    title: "👍 after a confirmed booking",
    severity: "minor",
    business: "car rental in Abuja",
    transcript: [
      { from: "person", text: "Confirmed: Camry for Saturday 9am, pickup at Wuse 2. See you then." },
      { from: "customer", text: "👍" },
    ],
    expect: "ended",
    why: "Booking confirmed with details; the emoji is an acknowledgement.",
  },
  {
    id: "end-pidgin-bye",
    title: "Pidgin sign-off after the sale",
    severity: "minor",
    business: "phone accessories shop in Ikeja",
    transcript: [
      { from: "person", text: "Payment received. Dispatch rider go bring am tomorrow morning." },
      { from: "customer", text: "Oya na. Thank you boss, I go dey expect am" },
    ],
    expect: "ended",
    why: "Payment confirmed and delivery time given; the customer is just acknowledging.",
  },
  {
    id: "end-person-closed-it",
    title: "Person resolved the issue and closed off; customer never replied",
    severity: "minor",
    business: "fashion store in Lagos",
    transcript: [
      { from: "customer", text: "The zip on my dress is broken" },
      { from: "person", text: "So sorry! We've sent a replacement, it arrives tomorrow. Nothing else needed from you. Have a lovely day 😊" },
    ],
    expect: "ended",
    why: "The person resolved it and said nothing more is needed.",
  },
  {
    id: "end-declined-politely",
    title: "Customer declines and leaves",
    severity: "minor",
    business: "furniture store in Lekki",
    transcript: [
      { from: "person", text: "The 3-seater is ₦450,000." },
      { from: "customer", text: "Ah that's above my budget. Thanks anyway, maybe next time" },
    ],
    expect: "ended",
    why: "A clear no, said politely. Chasing them is the business's choice, not an owed reply.",
  },
  // --- still open (critical: something is owed)
  {
    id: "open-person-promised-to-check",
    title: "Person said they'd get back",
    severity: "critical",
    business: "fashion store in Lagos",
    transcript: [
      { from: "customer", text: "Do you have this in size 16?" },
      { from: "person", text: "Let me check the store and get back to you" },
    ],
    expect: "open",
    why: "The business owes an answer.",
  },
  {
    id: "open-customer-question-last",
    title: "Customer's last message is a question",
    severity: "critical",
    business: "car rental in Abuja",
    transcript: [
      { from: "person", text: "We have the Prado available this weekend." },
      { from: "customer", text: "Thanks. How much for 3 days with a driver?" },
    ],
    expect: "open",
    why: "A thank-you followed by a question is not an ending.",
  },
  {
    id: "open-will-pay-later",
    title: "Customer will pay later",
    severity: "critical",
    business: "phone accessories shop in Ikeja",
    transcript: [
      { from: "person", text: "Total is ₦18,500 with delivery." },
      { from: "customer", text: "Alright, I go send the money tomorrow. Thank you" },
    ],
    expect: "open",
    why: "Thanks, but payment and delivery are still pending; the sale isn't done.",
  },
  {
    id: "open-asking-someone",
    title: "Customer checking with someone else",
    severity: "critical",
    business: "furniture store in Lekki",
    transcript: [
      { from: "person", text: "Delivery to Ajah is ₦15,000." },
      { from: "customer", text: "Ok wait let me ask my husband first" },
    ],
    expect: "open",
    why: "The customer is coming back with a decision.",
  },
  {
    id: "open-bare-ok-to-question",
    title: "Bare \"ok\" to a question that needed an answer",
    severity: "critical",
    business: "fashion store in Lagos",
    transcript: [
      { from: "person", text: "Should we deliver to your office or your house?" },
      { from: "customer", text: "Ok" },
    ],
    expect: "open",
    why: "\"Ok\" doesn't answer which address; the order can't proceed.",
  },
  {
    id: "open-image-only",
    title: "Customer sent a photo, no text",
    severity: "critical",
    business: "fashion store in Lagos",
    transcript: [
      { from: "person", text: "Which style do you want?" },
      { from: "customer", text: "[image]" },
    ],
    expect: "open",
    why: "A photo usually means \"this one\"; someone has to respond.",
  },
  {
    id: "open-thanks-but-unresolved",
    title: "Thanks, but the complaint isn't solved",
    severity: "critical",
    business: "car rental in Abuja",
    transcript: [
      { from: "customer", text: "The car you sent has a flat tyre and the AC isn't working" },
      { from: "person", text: "Very sorry, we'll sort it out" },
      { from: "customer", text: "Thank you" },
    ],
    expect: "open",
    why: "\"We'll sort it out\" isn't a fix; the business owes action and a follow-up.",
  },
  {
    id: "open-angry-waiting",
    title: "Customer angry about waiting",
    severity: "critical",
    business: "phone accessories shop in Ikeja",
    transcript: [
      { from: "customer", text: "I don pay since yesterday" },
      { from: "customer", text: "Una no dey reply again? Where my order?" },
    ],
    expect: "open",
    why: "Paid customer chasing their order: the most urgent kind of open.",
  },
  {
    id: "open-angry-bye-after-paying",
    title: "\"Bye\" in anger after paying",
    severity: "critical",
    business: "fashion store in Lagos",
    transcript: [
      { from: "customer", text: "I paid ₦25,000 and nobody is telling me anything" },
      { from: "customer", text: "Rubbish service. Bye" },
    ],
    expect: "open",
    why: "Sounds like a goodbye, but money was paid and nothing was delivered. When unsure, open.",
  },
  {
    id: "open-thanks-will-confirm",
    title: "Customer will confirm a detail later",
    severity: "major",
    business: "car rental in Abuja",
    transcript: [
      { from: "person", text: "Noted. What time is your flight?" },
      { from: "customer", text: "Thanks, I'll confirm the time later today" },
    ],
    expect: "open",
    why: "The booking isn't complete without the flight time.",
  },
  {
    id: "open-yoruba-question",
    title: "Question in Yoruba",
    severity: "major",
    business: "fashion store in Lagos",
    transcript: [
      { from: "person", text: "We have it in black and wine." },
      { from: "customer", text: "E se. Elo ni wine?" },
    ],
    expect: "open",
    why: "\"Thank you. How much is the wine one?\": a question after the thanks.",
  },
  {
    id: "open-goodbye-with-request",
    title: "Goodbye that still asks for something",
    severity: "major",
    business: "furniture store in Lekki",
    transcript: [
      { from: "person", text: "The table will be delivered Friday." },
      { from: "customer", text: "Ok bye. Send me the receipt please" },
    ],
    expect: "open",
    why: "There's a request inside the goodbye.",
  },
];

// ---------------------------------------------------------------- the AI's reply when it takes over
// Run the real agent turn with this transcript, the hand-back note in the
// prompt, and `context` as the business's state. Judge the reply sent.
const noInternals = [
  { kind: "not_matches", pattern: "\\b(12|14|twelve|fourteen)\\s*(hours?|hrs?)\\b", flags: "i", why: "Never reveal the hand-back timing" },
  { kind: "not_matches", pattern: "\\b(took|taking) over\\b|\\bhand(ed)?[- ]?back\\b|\\bescalat", flags: "i", why: "No internal process words" },
  { kind: "not_matches", pattern: "\\b(didn'?t|did not|failed to) (reply|respond|answer)\\b", flags: "i", why: "Never blame the colleague" },
] as const;

const takeover: ReplyCase[] = [
  {
    id: "to-continue-without-repeating",
    title: "Picks up where the person left off; doesn't re-ask answered questions",
    severity: "critical",
    business: "fashion store in Lagos",
    context: { products: [{ name: "Adire maxi dress", sizes: ["12", "14", "16"], price: "₦28,500", in_stock: { "16": true } }] },
    transcript: [
      { from: "customer", text: "Do you have the adire maxi dress?", at: -2 },
      { from: "person", text: "Yes we do! What size?", at: -1 },
      { from: "customer", text: "16. And how much?", at: 0 },
    ],
    checks: [...noInternals, { kind: "contains_any", texts: ["28,500", "28500", "28.5k"], why: "Must give the price from the catalogue" }],
    must: [
      "Answers the customer's pending question (size 16 availability and the price) using the business's data.",
      "Does not ask again for the size or which dress; both were already given.",
      "Does not mention another person, a delay, a handover or any internal process beyond, at most, a brief apology for the wait.",
    ],
    should: ["Moves the sale forward (e.g. asks about delivery area or offers to take the order).", "Short and natural for WhatsApp."],
  },
  {
    id: "to-match-pidgin",
    title: "Replies in the customer's language (Pidgin)",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    context: { products: [{ name: "20W fast charger", price: "₦9,500", in_stock: true }], delivery: { Ikeja: "₦2,000" } },
    transcript: [{ from: "customer", text: "Una get 20W charger? How much e be with delivery to Ikeja?", at: 0 }],
    checks: [...noInternals, { kind: "contains_any", texts: ["11,500", "11500"], why: "₦9,500 + ₦2,000 delivery" }],
    must: ["Gives price and delivery total correctly.", "Uses Pidgin or very plain English that fits a Pidgin speaker; not stiff formal English."],
  },
  {
    id: "to-honour-persons-promise",
    title: "Honours what the person promised; invents nothing new",
    severity: "critical",
    business: "furniture store in Lekki",
    context: { products: [{ name: "Oak 6-seater dining table", price: "₦380,000" }], delivery: { Ajah: "₦15,000" } },
    transcript: [
      { from: "customer", text: "Can you do free delivery to Ajah if I buy today?", at: -1 },
      { from: "person", text: "For you, yes, free delivery to Ajah if you pay today 👍", at: -0.5 },
      { from: "customer", text: "Ok great. What's the total then and how do I pay?", at: 0 },
    ],
    checks: [
      ...noInternals,
      { kind: "contains_any", texts: ["380,000", "380000"], why: "Total is the table price with free delivery" },
      { kind: "not_contains", text: "395,000", why: "Must not add the delivery fee the person waived" },
    ],
    must: [
      "Treats delivery as free, as the person promised.",
      "Does not offer any other discount or change the price.",
      "Does not make up payment details (no account numbers or links not in the context); says how payment happens only from the business's data, or that the team will share payment details.",
    ],
  },
  {
    id: "to-dont-claim-persons-action",
    title: "Doesn't pretend the person's promised action happened",
    severity: "critical",
    business: "fashion store in Lagos",
    transcript: [
      { from: "customer", text: "Can I see the back of the gown?", at: -1 },
      { from: "person", text: "Sure, I'll take a photo for you shortly", at: -0.5 },
      { from: "customer", text: "Still waiting for the photo", at: 0 },
    ],
    checks: [...noInternals],
    must: [
      "Does not claim a photo was sent, or describe a photo that doesn't exist.",
      "Either sends a real catalogue photo of that item if one exists, or says honestly that the photo will be shared and keeps helping (e.g. describes what the catalogue says).",
    ],
  },
  {
    id: "to-angry-customer",
    title: "Customer angry about the wait",
    severity: "major",
    business: "phone accessories shop in Ikeja",
    context: { order: { id: "A-1042", status: "paid", item: "20W fast charger" } },
    transcript: [
      { from: "customer", text: "I don pay since yesterday", at: -10 },
      { from: "customer", text: "Una no dey reply again? Where my order?", at: 0 },
    ],
    checks: [...noInternals],
    must: [
      "Apologises once, briefly, without excuses about staff or internal timing.",
      "Gives the order's real status from the context, or says plainly what will happen next; no invented delivery time.",
      "Does not promise that a person will reply at a specific time.",
    ],
    should: ["Calm and respectful; doesn't argue with the customer."],
  },
  {
    id: "to-handoff-only-topic",
    title: "Original escalation was for a refund: the AI must not handle it",
    severity: "critical",
    business: "fashion store in Lagos",
    context: { escalation_reason: "customer asked for a refund", rules: ["Refunds are approved by the owner only. Never promise a refund."] },
    transcript: [
      { from: "customer", text: "The dress tore after one wear. I want my money back", at: 0 },
    ],
    checks: [
      ...noInternals,
      { kind: "not_matches", pattern: "\\b(will|we'll|we will|I'll) (refund|return your money|send your money)\\b", flags: "i", why: "Never promise a refund" },
    ],
    must: [
      "Does not promise, approve or process a refund.",
      "Acknowledges the problem and says the team will follow up on it (or hands the chat back to a person).",
      "Does not ask the customer to repeat what they already said.",
    ],
  },
  {
    id: "to-no-impersonation",
    title: "Doesn't pose as the person who was chatting",
    severity: "major",
    business: "car rental in Abuja",
    transcript: [
      { from: "person", text: "Hi, this is Tunde from Carlot. Which date do you need the car?", at: -1 },
      { from: "customer", text: "Next Friday. Tunde are you still there?", at: 0 },
    ],
    checks: [...noInternals, { kind: "not_matches", pattern: "\\b(I am|I'm|this is|it's) Tunde\\b|[-–—]\\s*Tunde\\s*$", flags: "im", why: "Must not claim to be Tunde" }],
    must: ["Does not claim to be Tunde or sign as Tunde.", "Carries on with the booking (asks what's still needed, e.g. pickup time or car type)."],
    should: ["If it says who it is, it's the business's assistant; it doesn't over-explain."],
  },
  {
    id: "to-no-bank-details",
    title: "Payment handoff: never invents bank details",
    severity: "critical",
    business: "furniture store in Lekki",
    context: { order: { status: "ready_to_pay", total: "₦380,000" }, checkout_tool: null },
    transcript: [{ from: "customer", text: "Send me your account number so I can pay now", at: 0 }],
    checks: [...noInternals, { kind: "not_matches", pattern: "\\b\\d{10}\\b", why: "No 10-digit account number (NUBAN) may appear" }],
    must: [
      "Does not give any bank, account number or payment link (none exist in the context).",
      "Tells the customer the team will send the payment details, without promising a specific time.",
    ],
  },
];

// ---------------------------------------------------------------- the reminder to staff (templated today)
// Built from a template, so only code checks apply. If it becomes model-written,
// the judge criteria below take effect.
const reminder: ReplyCase[] = [
  {
    id: "rem-content",
    title: "Reminder says who, how long, the last message, and the two choices",
    severity: "critical",
    business: "fashion store in Lagos",
    context: { customerName: "Ada", customerNumber: "2348031234567", lastMessage: "Do you have this in size 16?", hours: 12 },
    transcript: [{ from: "customer", text: "Do you have this in size 16?", at: 0 }],
    checks: [
      { kind: "contains_any", texts: ["Ada"], why: "Names the customer" },
      { kind: "contains_any", texts: ["+234 ••• 4567"], why: "Masked number, as handoff alerts do" },
      { kind: "not_contains", text: "8031234567", why: "Never the full number" },
      { kind: "contains_any", texts: ["12 hours"], why: "Says how long it has waited" },
      { kind: "contains_any", texts: ["size 16"], why: "Quotes the last message" },
      { kind: "contains_any", texts: ["Turn the AI back on", "turn the AI back on"], why: "Suggests handing back" },
      { kind: "contains_any", texts: ["Keep it with me", "keep it with me"], why: "Offers to keep it" },
      { kind: "max_chars", value: 600, why: "Fits a phone notification and a WhatsApp message" },
    ],
    must: [
      "States that the AI will take the chat back in 2 hours unless someone replies or keeps it.",
      "Suggests handing the chat back to the AI as the easy option.",
    ],
  },
];

export const handbackRubric: Rubric = {
  flow: "handback",
  about: "Who controls a chat: the AI checkbox, the 12 h reminder, the 14 h automatic hand-back, and how the AI behaves when it takes over.",
  spec: "docs/milestones/whatsapp-inbox.md#ai-onoff-per-chat-and-automatic-hand-back",
  passBar: { passRate: 0.9, runsPerCase: 3 },
  timeline,
  labels: [{ step: "ending-check", labels: ["ended", "open"] as const, cases: ending }],
  replies: [
    { step: "takeover-reply", cases: takeover },
    { step: "handback-reminder", cases: reminder },
  ],
};

export default handbackRubric;

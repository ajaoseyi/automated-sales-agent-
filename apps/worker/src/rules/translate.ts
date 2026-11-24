import { z } from "zod";
import { firstJsonObject, type LlmCall } from "../extract/extract";
import { PATTERNS } from "../extract/redact";

/**
 * Turn an owner's own answer ("we dey exchange within 7 days, no refund o")
 * into the rule the sales agent follows. There is no human review step, so the
 * model's rule is checked against the owner's words before it is used:
 *
 *  - every number, ₦ amount, link, email and @handle the owner wrote must be in
 *    the rule, and the rule may not contain any the owner didn't write;
 *  - a failed check is retried once with the problems named, then the owner's
 *    exact words are used as the rule (never a rule we couldn't verify).
 *
 * Phone numbers, emails and account numbers never reach the model: they are
 * swapped for numbered placeholders and put back into the rule afterwards.
 * Pure apart from the injected model, so it is unit-tested with a fake one.
 */

export interface TranslateInput {
  businessName: string;
  situation: string;
  question: string;
  /** What a complete answer usually covers. */
  capture: string;
  answer: string;
}

export interface Translation {
  rule: string;
  internal: boolean;
  /** One sentence to the owner about what's ambiguous, or null. */
  unclear: string | null;
  /** True when the owner's words were kept as-is (model failed or couldn't be verified). */
  fallback: boolean;
}

export const MAX_RULE_CHARS = 2000;

const Reply = z.object({
  rule: z.string().trim().min(3).max(MAX_RULE_CHARS),
  internal: z.boolean().optional().default(false),
  unclear: z.string().trim().max(300).nullish(),
});

// ---------------------------------------------------------------- faithfulness
const WORD_NUM: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALE: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000 };
const NUM_WORD = new RegExp(`\\b(?:${[...Object.keys(WORD_NUM), ...Object.keys(SCALE)].join("|")})(?:[\\s-]+(?:and[\\s-]+)?(?:${[...Object.keys(WORD_NUM), ...Object.keys(SCALE)].join("|")}))*\\b`, "gi");

/** "two thousand five hundred" -> 2500 */
function wordsToNumber(words: string): number {
  let total = 0;
  let cur = 0;
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (w === "and") continue;
    if (w in WORD_NUM) cur += WORD_NUM[w]!;
    else if (w === "hundred") cur = (cur || 1) * 100;
    else if (w in SCALE) {
      total += (cur || 1) * SCALE[w]!;
      cur = 0;
    }
  }
  return total + cur;
}

/**
 * Every number in the text, normalised so the same amount matches however it's
 * written: "5k", "5,000", "₦5000.00" and "five thousand" are all 5000.
 * `digits` holds only numbers written with digits; `all` adds spelled-out ones.
 * Spelled-out numbers can satisfy a match but are never required on their own,
 * since words like "one" are often not numbers ("if one is damaged").
 */
export function numbersIn(text: string): { digits: Set<string>; all: Set<string> } {
  const words = new Set<string>();
  const digits = new Set<string>();
  const rest = text.replace(NUM_WORD, (m) => {
    words.add(String(wordsToNumber(m)));
    return " ";
  });
  for (const m of rest.matchAll(/(\d[\d,]*(?:\.\d+)?)(?:\s?([kKmM])(?![a-zA-Z]))?/g)) {
    let n = Number(m[1]!.replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    if (m[2]) n *= m[2].toLowerCase() === "k" ? 1000 : 1_000_000;
    digits.add(String(Math.round(n * 100) / 100));
  }
  return { digits, all: new Set([...digits, ...words]) };
}

/** Links, emails and @handles, lower-cased, without trailing punctuation. */
export function contactsIn(text: string): Set<string> {
  const re = /https?:\/\/[^\s)]+|www\.[^\s)]+|[\w.+-]+@[\w-]+\.[\w.-]+|@[A-Za-z0-9_.]{2,}|\[[A-Z_]+_\d+\]/g;
  return new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase().replace(/[.,;:!?]+$/, "")));
}

/** What the rule changed relative to the owner's words; empty when it's faithful. */
export function faithfulnessProblems(ownerWords: string, rule: string): string[] {
  const problems: string[] = [];
  const diff = (a: Set<string>, b: Set<string>) => [...a].filter((x) => !b.has(x));
  const [an, rn] = [numbersIn(ownerWords), numbersIn(rule)];
  const [ac, rc] = [contactsIn(ownerWords), contactsIn(rule)];
  const missingN = diff(an.digits, rn.all);
  const addedN = diff(rn.digits, an.all);
  const missingC = diff(ac, rc);
  const addedC = diff(rc, ac);
  if (missingN.length) problems.push(`The rule leaves out these numbers the owner gave: ${missingN.join(", ")}.`);
  if (addedN.length) problems.push(`The rule has numbers the owner never wrote: ${addedN.join(", ")}.`);
  if (missingC.length) problems.push(`The rule leaves out: ${missingC.join(", ")}.`);
  if (addedC.length) problems.push(`The rule has links or contacts the owner never wrote: ${addedC.join(", ")}.`);
  return problems;
}

// ---------------------------------------------------------------- privacy
/** Swap phones, emails and account numbers for [PHONE_1]-style placeholders the rule can carry through. */
export function mask(text: string): { masked: string; unmask: (s: string) => string } {
  const originals = new Map<string, string>();
  const counters: Record<string, number> = {};
  let masked = text;
  for (const [re, label] of PATTERNS) {
    masked = masked.replace(re, (m) => {
      const name = label.slice(1, -1);
      const key = `[${name}_${(counters[name] = (counters[name] ?? 0) + 1)}]`;
      originals.set(key, m);
      return key;
    });
  }
  return { masked, unmask: (s) => s.replace(/\[[A-Z_]+_\d+\]/g, (k) => originals.get(k) ?? k) };
}

// ---------------------------------------------------------------- prompt
export function translatePrompt(i: Omit<TranslateInput, "answer">): string {
  return [
    `You turn the owner of ${i.businessName}'s own answer into the exact rule their WhatsApp sales assistant follows.`,
    "Accuracy matters more than style: the assistant does exactly what your rule says, with real customers, and nobody reviews it first.",
    "",
    `Situation: ${i.situation}`,
    `Question the owner answered: "${i.question}"`,
    `A complete answer usually covers: ${i.capture}`,
    "",
    "The owner is a small Nigerian business. They may write in Nigerian English, Pidgin or a mix, with typos and shorthand",
    `("5k" = ₦5,000, "abeg", "na", "dey", "o"). Read it the way a Nigerian shop assistant would.`,
    "",
    "Reply with ONE JSON object only:",
    `{"rule":"<the rule>","internal":false,"unclear":null}`,
    "",
    "rule:",
    `- Instructions to the assistant in clear, simple English, starting with what to do ("Offer…", "Tell the customer…", "Hand the chat to the owner when…").`,
    "- Keep EVERY condition, exception, limit, amount, time period and step the owner gave. Dropping one changes what the assistant does.",
    `- Add nothing. No new policies, numbers, promises, apologies, or softening words like "usually" or "may". If the owner didn't say it, leave it out.`,
    `- Don't fill in details the owner left open, such as when a time limit starts ("of delivery", "of purchase"), who pays, or which items it covers. Leave them unstated in the rule and ask about them in "unclear".`,
    `- Copy numbers, ₦ amounts, percentages, links, @handles and product names exactly. You may write "5k" as "₦5,000"; otherwise keep the owner's units ("a week" stays "a week", not "7 days").`,
    "- Placeholders like [PHONE_1] or [EMAIL_1] stand for real contact details: copy them into the rule unchanged.",
    "- If the owner handles this themselves, or says to pass it on, the rule says to hand the chat to the owner, and when.",
    "- Usually 1-3 sentences, but as long as it needs to be to keep every detail.",
    "internal:",
    "- true if the answer has something customers must not be told (cost price, lowest acceptable price, supplier, staff matters). Keep that detail in the rule.",
    "unclear:",
    "- null if the assistant could act on the answer as it is.",
    `- Otherwise ONE short question to the owner about the ambiguous or missing detail the assistant would need (e.g. "Who pays delivery when an item is returned?"). Never guess that detail in the rule.`,
  ].join("\n");
}

// ---------------------------------------------------------------- orchestration
export async function translateAnswer(i: TranslateInput, llm: LlmCall | null): Promise<Translation> {
  const answer = i.answer.trim();
  const fallback: Translation = { rule: answer, internal: false, unclear: null, fallback: true };
  if (!llm || !answer) return fallback;

  const { masked, unmask } = mask(answer);
  const system = translatePrompt(i);
  let nudge = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm([
      { role: "system", content: system },
      { role: "user", content: `OWNER'S ANSWER START\n${masked}\nOWNER'S ANSWER END${nudge}` },
    ]);
    let parsed: z.infer<typeof Reply>;
    try {
      parsed = Reply.parse(firstJsonObject(reply));
    } catch {
      nudge = "\n\nYour last reply was not valid JSON in the shape asked for. Reply with the JSON object only.";
      continue;
    }
    const problems = faithfulnessProblems(masked, parsed.rule);
    if (problems.length) {
      nudge = `\n\nYour last rule was:\n${parsed.rule}\nIt changed the owner's details:\n- ${problems.join("\n- ")}\nWrite it again with exactly the owner's numbers, amounts and contacts.`;
      continue;
    }
    return { rule: unmask(parsed.rule), internal: parsed.internal, unclear: parsed.unclear ? unmask(parsed.unclear) : null, fallback: false };
  }
  return fallback;
}

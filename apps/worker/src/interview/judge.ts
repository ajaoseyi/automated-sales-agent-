import { z } from "zod";
import { MAX_FOLLOWUPS } from "@sa/db";
import { firstJsonObject, type LlmCall } from "../extract/extract";
import { faithfulnessProblems } from "../rules/translate";

/**
 * Decide what to do with the owner's answer for one situation: save it as a
 * rule, ask ONE follow-up (at most MAX_FOLLOWUPS per situation), or record that
 * the owner wants these chats handed to them. Pure apart from the injected model.
 */

export type Verdict =
  | { action: "rule"; rule: string; internal: boolean; fallback?: boolean }
  | { action: "followup"; question: string }
  | { action: "handoff"; rule: string };

export interface JudgeInput {
  businessName: string;
  situation: string;
  scenarioQuestion: string;
  capture: string;
  /** This situation's conversation so far, oldest first; the last turn is the owner's. */
  turns: { role: "interviewer" | "owner"; text: string }[];
  followupsUsed: number;
}

const Reply = z.object({
  action: z.enum(["rule", "followup", "handoff"]),
  rule: z.string().trim().max(800).optional().default(""),
  question: z.string().trim().max(400).optional().default(""),
  internal: z.boolean().optional().default(false),
});

export function judgePrompt(i: JudgeInput): string {
  const canFollow = i.followupsUsed < MAX_FOLLOWUPS;
  return [
    `You help the owner of ${i.businessName}, a small Nigerian business, write the rules its WhatsApp sales assistant follows.`,
    `Situation: ${i.situation}. Question asked: "${i.scenarioQuestion}". A good answer covers: ${i.capture}.`,
    "Read the owner's answer(s) below. They may write in Nigerian English or Pidgin.",
    "",
    "Reply with ONE JSON object only:",
    `{"action":"rule","rule":"<instruction for the assistant, 1-3 sentences, keep exact numbers, ₦ amounts, days>","internal":false}`,
    canFollow ? `or {"action":"followup","question":"<ONE short, friendly follow-up question>"}` : "(No more follow-up questions are allowed: you must return a rule or handoff.)",
    `or {"action":"handoff","rule":"<when to hand the chat to the owner>"}  — when the owner says they want to handle this themselves / the assistant should not deal with it.`,
    "",
    "Guidance:",
    canFollow
      ? "- Ask a follow-up ONLY if a detail the assistant truly needs is missing or unclear (e.g. a number, a time limit, who pays). Don't ask for things already answered."
      : "",
    "- Write the rule only from what the owner said. Never add policies, numbers or promises they didn't give.",
    "- Keep every condition, exception, amount and time period the owner gave, and copy numbers, ₦ amounts and links exactly. The rule is used with real customers without review.",
    "- internal=true if the rule contains something customers must not be told (cost price, lowest price, private limits).",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function judgeAnswer(i: JudgeInput, llm: LlmCall | null): Promise<Verdict> {
  const ownerWords = i.turns.filter((t) => t.role === "owner").map((t) => t.text.trim()).filter(Boolean).join(" ");
  const fallback: Verdict = { action: "rule", rule: ownerWords, internal: false, fallback: true };
  if (!llm) return fallback;

  const transcript = i.turns.map((t) => `${t.role === "owner" ? "Owner" : "Interviewer"}: ${t.text}`).join("\n");
  const reply = await llm([
    { role: "system", content: judgePrompt(i) },
    { role: "user", content: transcript },
  ]);
  let parsed: z.infer<typeof Reply>;
  try {
    parsed = Reply.parse(firstJsonObject(reply));
  } catch {
    return fallback; // a garbled reply never loses the owner's answer
  }
  if (parsed.action === "followup") {
    if (parsed.question && i.followupsUsed < MAX_FOLLOWUPS) return { action: "followup", question: parsed.question };
    return fallback;
  }
  if (parsed.action === "handoff") return { action: "handoff", rule: parsed.rule || "Hand these chats to the owner." };
  if (!parsed.rule) return fallback;
  // Rules go live without review: one that changes the owner's numbers, amounts
  // or contacts is never used. The owner's own words are kept instead.
  if (faithfulnessProblems(ownerWords, parsed.rule).length) return { ...fallback, internal: parsed.internal };
  return { action: "rule", rule: parsed.rule, internal: parsed.internal };
}

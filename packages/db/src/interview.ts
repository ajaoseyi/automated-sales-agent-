import { sql } from "kysely";
import type { Tx } from "./client";
import type { Coverage } from "./coverage";

/**
 * The setup interview: one situation at a time, from the ones still missing
 * (or only seen in a chat), asked with the situation's scenario question. The
 * worker reads each owner answer and either asks one follow-up or saves a rule
 * card and moves on. Shared by the web app (start, skip) and the worker.
 */

export const MAX_FOLLOWUPS = 2;

export interface InterviewSituation {
  key: string;
  situation: string;
  scenario_question: string;
  capture: string;
  is_supporting: boolean;
}

/** Situations to ask about, in the usual order: missing first-class gaps, then ones to confirm. */
export function interviewQueue(situations: { key: string; is_supporting: boolean }[], coverage: Coverage): string[] {
  const core = situations.filter((s) => !s.is_supporting && coverage[s.key]);
  return [
    ...core.filter((s) => coverage[s.key]!.status === "missing").map((s) => s.key),
    ...core.filter((s) => coverage[s.key]!.status === "partial").map((s) => s.key),
  ];
}

/** The first question for a situation, mentioning what we saw in a chat when there is something to confirm. */
export function openingQuestion(s: InterviewSituation, seenInChat?: string | null): string {
  if (seenInChat) return `${s.situation}. From your WhatsApp chats it looks like: “${seenInChat}” Is that your rule? If not, how do you handle it?\n\n${s.scenario_question}`;
  return `${s.situation}. ${s.scenario_question}`;
}

/** The business's draft profile version id, created when missing (safe against a concurrent create). */
export async function draftVersionId(trx: Tx, businessId: string): Promise<string> {
  const found = await trx.selectFrom("profile_versions").select("id").where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst();
  if (found) return found.id;
  await trx
    .insertInto("profile_versions")
    .values({ business_id: businessId, version: sql<number>`app.next_profile_version(${businessId}::uuid)`, status: "draft" })
    .onConflict((oc) => oc.column("business_id").where("status", "=", "draft").doNothing())
    .execute();
  return (await trx.selectFrom("profile_versions").select("id").where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirstOrThrow()).id;
}

/** A rule inferred from a chat export for this situation (shown when asking the owner to confirm it). */
async function chatHint(trx: Tx, versionId: string, key: string): Promise<string | null> {
  const row = await trx
    .selectFrom("protocol_cards")
    .innerJoin("documents", (j) => j.on(sql<boolean>`documents.id::text = protocol_cards.source_ref`))
    .select("protocol_cards.rule_summary")
    .where("protocol_cards.profile_version_id", "=", versionId)
    .where("protocol_cards.situation_key", "=", key)
    .where("protocol_cards.source", "=", "document")
    .where("documents.type", "=", "whatsapp")
    .executeTakeFirst();
  return row?.rule_summary ?? null;
}

/**
 * Move a session to its next situation: ask its opening question, or finish the
 * interview with a closing message when the queue is empty. `skippedKey` marks
 * the current situation as deliberately skipped (owner handles those chats).
 */
export async function advanceInterview(trx: Tx, sessionId: string, opts: { skippedKey?: string } = {}): Promise<{ done: boolean; next: string | null }> {
  const s = await trx.selectFrom("interview_sessions").selectAll().where("id", "=", sessionId).executeTakeFirstOrThrow();
  const versionId = s.profile_version_id ?? (await draftVersionId(trx, s.business_id));
  if (opts.skippedKey) {
    await trx
      .updateTable("profile_versions")
      .set({ skipped_situations: sql`array(select distinct unnest(skipped_situations || array[${opts.skippedKey}]::text[]))` })
      .where("id", "=", versionId)
      .execute();
  }
  const [next, ...rest] = s.queue;
  const skipped = opts.skippedKey ? [...new Set([...s.skipped, opts.skippedKey])] : s.skipped;
  if (!next) {
    await trx.updateTable("interview_sessions").set({ status: "completed", current_situation: null, queue: [], skipped, followups_used: 0, last_error: null, updated_at: sql`now()` }).where("id", "=", sessionId).execute();
    await trx.insertInto("interview_messages").values({ business_id: s.business_id, session_id: sessionId, role: "interviewer", situation_key: null, text: "That's everything for now — thank you! Your agent uses these answers straight away. You can change any of them in Setup, under Protocols." }).execute();
    return { done: true, next: null };
  }
  const sit = await trx.selectFrom("situations").select(["key", "situation", "scenario_question", "capture", "is_supporting"]).where("key", "=", next).executeTakeFirstOrThrow();
  await trx.updateTable("interview_sessions").set({ current_situation: next, queue: rest, skipped, followups_used: 0, last_error: null, updated_at: sql`now()` }).where("id", "=", sessionId).execute();
  await trx.insertInto("interview_messages").values({ business_id: s.business_id, session_id: sessionId, role: "interviewer", situation_key: next, text: openingQuestion(sit, await chatHint(trx, versionId, next)) }).execute();
  return { done: false, next };
}

/** Save (or replace) the interview's rule card for a situation in the draft version. */
export async function saveInterviewCard(
  trx: Tx,
  c: { businessId: string; versionId: string; sessionId: string; key: string; title: string; ownerWords: string; rule: string; internal: boolean },
) {
  await trx.deleteFrom("protocol_cards").where("profile_version_id", "=", c.versionId).where("source", "=", "interview").where("situation_key", "=", c.key).where("status", "=", "draft").execute();
  await trx
    .insertInto("protocol_cards")
    .values({
      business_id: c.businessId,
      profile_version_id: c.versionId,
      situation_key: c.key,
      title: c.title,
      owner_words: c.ownerWords.slice(0, 4000),
      rule_summary: c.rule.slice(0, 1000),
      source: "interview",
      source_ref: c.sessionId,
      visibility: c.internal ? "internal" : "public",
      status: "draft",
    })
    .execute();
}

import type { PgBoss } from "pg-boss";
import { HANDBACK_REMIND_HOURS, HANDBACK_TAKEOVER_HOURS, logEvent, QUEUES, REPLY_WINDOW_HOURS, RESUME_AI, sql, withSystem, type Db, type Tx } from "@sa/db";
import { chat, llmAvailable } from "@sa/llm";
import { buildEndingMessages, ENDING_MAX_TOKENS, ENDING_WINDOW, parseEnding, quickEnding, type EndingLine, type EndingVerdict } from "../agent/ending";

/** Chats handled per sweep run (the next run picks up the rest). */
const BATCH = 50;

/**
 * Every 10 minutes: paused chats nobody on the business side has touched.
 *  - 12 h quiet: if the chat has clearly ended, leave it be; otherwise send the
 *    hand-back reminder (push + email/WhatsApp, like a handoff alert).
 *  - 2 h after the reminder, still nothing: the AI takes the chat back, answers
 *    the customer's last message if it's unanswered and WhatsApp still allows a
 *    reply, and everyone who got the reminder hears that it did.
 * A teammate replying, ticking "AI replies", or pressing "Keep it with me"
 * restarts the clock (see app.handback_due).
 */
export function handbackSweepHandler(db: Db, boss: PgBoss) {
  return async () => {
    const { rows } = await sql<{ business_id: string; conversation_id: string; stage: "remind" | "takeover" }>`
      select * from app.handback_due(${HANDBACK_REMIND_HOURS}, ${HANDBACK_TAKEOVER_HOURS}, ${BATCH})`.execute(db);
    if (!rows.length) return;
    let reminded = 0, ended = 0, tookOver = 0;
    for (const r of rows) {
      const tx = <R>(fn: (trx: Tx) => Promise<R>) => withSystem(db, { businessId: r.business_id }, fn);
      try {
        if (r.stage === "remind") {
          const verdict = await judgeEnding(tx, r.business_id, r.conversation_id);
          const done = await tx((trx) => remindOrClose(trx, r.conversation_id, verdict));
          if (done === "ended") ended++;
          if (done === "reminded") {
            reminded++;
            await boss.send(QUEUES.notifyHandoff.name, { businessId: r.business_id, conversationId: r.conversation_id, reason: "no reply for 12 hours", kind: "reminder" }, { singletonKey: `reminder-${r.conversation_id}` });
          }
        } else {
          const res = await tx((trx) => takeBack(trx, r.conversation_id));
          if (!res) continue;
          tookOver++;
          if (res.answerMessageId) {
            await boss.send(QUEUES.agentTurn.name, { businessId: r.business_id, conversationId: r.conversation_id, messageId: res.answerMessageId, handback: true }, { singletonKey: res.answerMessageId });
          }
          await boss.send(QUEUES.notifyHandoff.name, { businessId: r.business_id, conversationId: r.conversation_id, reason: "no reply", kind: "takeover" }, { singletonKey: `takeover-${r.conversation_id}` });
        }
      } catch (e) {
        // One bad chat mustn't stop the others; it comes up again next run.
        console.error(`[handback-sweep] ${r.conversation_id} (${r.stage}):`, e instanceof Error ? e.message : e);
      }
    }
    console.log(`[handback-sweep] ${rows.length} due: ${reminded} reminded, ${ended} judged ended, ${tookOver} handed back to the AI`);
  };
}

type TxRunner = <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>;

/** Read the last messages and decide if the chat has clearly ended (model call outside any transaction). */
async function judgeEnding(tx: TxRunner, businessId: string, conversationId: string): Promise<EndingVerdict> {
  const lines = await tx(async (trx) =>
    (
      await trx
        .selectFrom("messages")
        .select(["direction", "sender", "text"])
        .where("conversation_id", "=", conversationId)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(ENDING_WINDOW)
        .execute()
    ).reverse() as EndingLine[],
  );
  const quick = quickEnding(lines);
  if (quick) return quick;
  if (!llmAvailable("CHAT")) return { state: "open", reason: "no model available to check" };
  const t0 = Date.now();
  let error: string | null = null;
  try {
    return parseEnding(await chat(buildEndingMessages(lines), { profile: "CHAT", temperature: 0, maxTokens: ENDING_MAX_TOKENS, traceName: "ending-check" }));
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    return { state: "open", reason: "the check failed" };
  } finally {
    await tx((trx) => trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "chat", latency_ms: Date.now() - t0, error, conversation_id: conversationId }).execute()).catch(() => {});
  }
}

/** Record the 12-hour outcome, unless someone acted while the check ran. */
async function remindOrClose(trx: Tx, conversationId: string, verdict: EndingVerdict): Promise<"reminded" | "ended" | null> {
  const res = await trx
    .updateTable("conversations")
    .set(verdict.state === "ended" ? { handback_ended_at: sql`now()` } : { handback_reminded_at: sql`now()` })
    .where("id", "=", conversationId)
    .where("status", "=", "paused_for_human")
    .where("handback_reminded_at", "is", null)
    .where(sql<boolean>`greatest(paused_at, (select max(m.created_at) from messages m where m.conversation_id = conversations.id and m.sender = 'human'))
      < now() - make_interval(hours => ${HANDBACK_REMIND_HOURS})`)
    .executeTakeFirst();
  if (!Number(res.numUpdatedRows ?? 0)) return null;
  await logEvent(trx, verdict.state === "ended" ? "handback_ended" : "handback_reminder", "conversation", conversationId, { reason: verdict.reason });
  return verdict.state === "ended" ? "ended" : "reminded";
}

/** Give the chat back to the AI. Returns the customer message to answer, if any. */
async function takeBack(trx: Tx, conversationId: string): Promise<{ answerMessageId: string | null } | null> {
  const res = await trx
    .updateTable("conversations")
    .set(RESUME_AI)
    .where("id", "=", conversationId)
    .where("status", "=", "paused_for_human")
    .where("handback_reminded_at", "<", sql<Date>`now() - make_interval(hours => ${HANDBACK_TAKEOVER_HOURS})`)
    .where(sql<boolean>`greatest(paused_at, (select max(m.created_at) from messages m where m.conversation_id = conversations.id and m.sender = 'human')) < handback_reminded_at`)
    .returning(["channel", "last_inbound_at"])
    .executeTakeFirst();
  if (!res) return null;
  await logEvent(trx, "auto_handback", "conversation", conversationId);
  const last = await trx
    .selectFrom("messages")
    .select(["id", "direction", "created_at"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  const inWindow =
    res.channel !== "whatsapp" || (!!res.last_inbound_at && Date.now() - new Date(res.last_inbound_at as unknown as string).getTime() < REPLY_WINDOW_HOURS * 3600_000);
  return { answerMessageId: last?.direction === "inbound" && inWindow ? last.id : null };
}

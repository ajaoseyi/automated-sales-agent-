import type { PgBoss } from "pg-boss";
import { QUEUES, sql, type BusinessJob, type Db, type Tx } from "@sa/db";
import { chat, llmAvailable, traced, withTraceAttributes } from "@sa/llm";
import { businessHandler } from "../handler";
import { buildSummaryMessages, cleanSummary, HISTORY_LIMIT, needsSummary, SUMMARY_MAX_INPUT, SUMMARY_MAX_TOKENS } from "../agent/summary";

export interface SummarizeConversationJob extends BusinessJob {
  conversationId: string;
}

/** Messages of a conversation after the summary cursor, in chat order (created_at, then id). */
export function messagesAfterCursor(trx: Tx, conversationId: string, cursor: string | null) {
  let q = trx.selectFrom("messages").where("conversation_id", "=", conversationId);
  if (cursor) q = q.where(sql<boolean>`(created_at, id) > (select m.created_at, m.id from messages m where m.id = ${cursor})`);
  return q;
}

/** Queue a summarise run if enough messages have left the window. Never fails the caller. */
export async function maybeQueueSummary(boss: PgBoss, businessId: string, conversationId: string, unsummarised: number): Promise<void> {
  if (!needsSummary(unsummarised)) return;
  await boss
    .send(QUEUES.summarizeConversation.name, { businessId, conversationId }, { singletonKey: conversationId })
    .catch((e) => console.warn(`[summarize] couldn't queue for ${conversationId}: ${e instanceof Error ? e.message : String(e)}`));
}

/**
 * Fold the messages that have left the agent's history window into the
 * conversation's rolling summary. The model call runs outside any transaction;
 * the write only lands if no other run moved the cursor meanwhile. If more is
 * still waiting (a very long chat), it queues itself again.
 */
export function summarizeConversationHandler(db: Db, boss: PgBoss) {
  return businessHandler<SummarizeConversationJob>(db, ({ job, tx }) => {
    const { businessId, conversationId } = job.data;
    return withTraceAttributes({ traceName: "summarize-conversation", sessionId: conversationId, tags: ["summary"], metadata: { businessId, jobId: job.id } }, () =>
      traced("summarize-conversation", { type: "chain" }, async (obs) => {
        const ctx = await tx(async (trx) => {
          const c = await trx.selectFrom("conversations").select(["summary", "summary_through_message_id"]).where("id", "=", conversationId).executeTakeFirst();
          if (!c) return null;
          const pending = await messagesAfterCursor(trx, conversationId, c.summary_through_message_id)
            .select(["id", "direction", "sender", "text"])
            .orderBy("created_at")
            .orderBy("id")
            .execute();
          // Only what has left the window; the recent messages the agent sees verbatim.
          const out = pending.slice(0, Math.max(0, pending.length - HISTORY_LIMIT));
          return { ...c, batch: out.slice(0, SUMMARY_MAX_INPUT), more: out.length > SUMMARY_MAX_INPUT, pending: pending.length };
        });
        if (!ctx || !ctx.batch.length) {
          obs.update({ output: { skipped: "nothing to summarise" } });
          return;
        }
        if (!llmAvailable("CHAT")) {
          obs.update({ level: "WARNING", output: { skipped: "no LLM available" } });
          return;
        }

        const t0 = Date.now();
        let error: string | null = null;
        let raw: string;
        try {
          raw = await chat(buildSummaryMessages(ctx.summary, ctx.batch), { profile: "CHAT", temperature: 0, maxTokens: SUMMARY_MAX_TOKENS, traceName: "conversation-summary" });
        } catch (e) {
          error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
          throw e; // pg-boss retries
        } finally {
          await tx((trx) => trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "chat", latency_ms: Date.now() - t0, error, conversation_id: conversationId }).execute()).catch(() => {});
        }
        const summary = cleanSummary(raw);
        if (!summary) throw new Error("empty summary");

        const through = ctx.batch.at(-1)!.id;
        const moved = await tx((trx) =>
          trx
            .updateTable("conversations")
            .set({ summary, summary_through_message_id: through })
            .where("id", "=", conversationId)
            .where(sql<boolean>`summary_through_message_id is not distinct from ${ctx.summary_through_message_id}`)
            .executeTakeFirst(),
        );
        const saved = Number(moved.numUpdatedRows) > 0;
        obs.update({ output: summary, metadata: { messages: ctx.batch.length, saved, more: ctx.more } });
        if (!saved) return; // another run got there first; its result stands
        console.log(`[summarize] ${conversationId}: folded ${ctx.batch.length} messages into the summary`);
        if (ctx.more) await maybeQueueSummary(boss, businessId, conversationId, ctx.pending - ctx.batch.length);
      }),
    );
  });
}

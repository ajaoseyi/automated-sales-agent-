import type { PgBoss } from "pg-boss";
import { advanceInterview, draftVersionId, sql, type BusinessJob, type Db } from "@sa/db";
import { chat, llmAvailable, traced, withTraceAttributes } from "@sa/llm";
import { businessHandler } from "../handler";
import { redactText } from "../extract/redact";
import type { LlmCall } from "../extract/extract";
import { judgeAnswer, type Verdict } from "../interview/judge";
import { saveInterviewCard } from "@sa/db";
import { queueMerge } from "./extract-document";

export interface InterviewStepJob extends BusinessJob {
  sessionId: string;
  /** The owner message this step answers (so a duplicate job is a no-op). */
  messageId: string;
}

/**
 * React to the owner's latest interview answer: follow-up question, or save a
 * draft rule card and ask about the next missing situation. The model call is
 * outside any transaction; the write re-checks that nothing moved meanwhile.
 * If the model keeps failing, the last attempt saves the owner's own words as
 * the rule so the interview never gets stuck.
 */
export function interviewStepHandler(db: Db, boss: PgBoss) {
  return businessHandler<InterviewStepJob>(db, ({ job, tx }) => {
    const { businessId, sessionId, messageId } = job.data;
    const meta = job as unknown as { retryCount?: number; retryLimit?: number };
    const lastAttempt = (meta.retryCount ?? 0) >= (meta.retryLimit ?? 0);
    return withTraceAttributes({ traceName: "interview-step", sessionId, tags: ["interview"], metadata: { businessId, jobId: job.id } }, () =>
      traced("interview-step", { type: "chain" }, async (obs) => {
        const ctx = await tx(async (trx) => {
          const s = await trx.selectFrom("interview_sessions").selectAll().where("id", "=", sessionId).executeTakeFirst();
          if (!s || s.status !== "active" || !s.current_situation) return null;
          const turns = await trx
            .selectFrom("interview_messages")
            .select(["id", "role", "text"])
            .where("session_id", "=", sessionId)
            .where("situation_key", "=", s.current_situation)
            .orderBy("created_at")
            .execute();
          const last = turns.at(-1);
          if (!last || last.role !== "owner" || last.id !== messageId) return null; // superseded or already answered
          const sit = await trx.selectFrom("situations").selectAll().where("key", "=", s.current_situation).executeTakeFirstOrThrow();
          const b = await trx.selectFrom("businesses").select("name").where("id", "=", businessId).executeTakeFirstOrThrow();
          return { s, sit, turns, businessName: b.name };
        });
        if (!ctx) {
          obs.update({ output: { skipped: "nothing to answer" } });
          return;
        }

        const llm: LlmCall | null = llmAvailable("CHAT")
          ? async (messages) => {
              const t0 = Date.now();
              let error: string | null = null;
              try {
                return await chat(messages, { profile: "CHAT", temperature: 0, maxTokens: 600, traceName: "interview-judge" });
              } catch (e) {
                error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
                throw e;
              } finally {
                await tx((trx) => trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "chat", latency_ms: Date.now() - t0, error }).execute()).catch(() => {});
              }
            }
          : null;

        const input = {
          businessName: ctx.businessName,
          situation: ctx.sit.situation,
          scenarioQuestion: ctx.sit.scenario_question,
          capture: ctx.sit.capture,
          turns: ctx.turns.map((t) => ({ role: t.role, text: redactText(t.text).text })),
          followupsUsed: ctx.s.followups_used,
        };
        let verdict: Verdict;
        let note: string | null = null;
        try {
          verdict = await judgeAnswer(input, llm);
        } catch (e) {
          if (!lastAttempt) throw e; // pg-boss retries with backoff
          verdict = await judgeAnswer(input, null);
          note = "The AI helper was unavailable, so your answer was saved exactly as you wrote it.";
        }

        await tx(async (trx) => {
          // Re-check: the owner may have skipped or answered again while we waited.
          const now = await trx.selectFrom("interview_sessions").select(["status", "current_situation", "followups_used"]).where("id", "=", sessionId).executeTakeFirst();
          const newest = await trx.selectFrom("interview_messages").select("id").where("session_id", "=", sessionId).orderBy("created_at", "desc").executeTakeFirst();
          if (!now || now.status !== "active" || now.current_situation !== ctx.s.current_situation || newest?.id !== messageId) return;

          if (verdict.action === "followup") {
            await trx.insertInto("interview_messages").values({ business_id: businessId, session_id: sessionId, role: "interviewer", situation_key: ctx.s.current_situation, text: verdict.question }).execute();
            await trx.updateTable("interview_sessions").set({ followups_used: now.followups_used + 1, last_error: null, updated_at: sql`now()` }).where("id", "=", sessionId).execute();
            return;
          }
          const versionId = ctx.s.profile_version_id ?? (await draftVersionId(trx, businessId));
          await saveInterviewCard(trx, {
            businessId,
            versionId,
            sessionId,
            key: ctx.s.current_situation!,
            title: ctx.sit.situation,
            ownerWords: ctx.turns.filter((t) => t.role === "owner").map((t) => t.text).join("\n"),
            rule: verdict.rule,
            internal: verdict.action === "rule" ? verdict.internal : false,
          });
          await trx.insertInto("interview_messages").values({
            business_id: businessId,
            session_id: sessionId,
            role: "interviewer",
            situation_key: ctx.s.current_situation,
            text: `${note ? note + " " : ""}Got it — saved as: “${verdict.rule}”`,
          }).execute();
          await advanceInterview(trx, sessionId);
        });
        if (verdict.action !== "followup") await queueMerge(boss, businessId);
        obs.update({ output: verdict });
      }),
    );
  });
}

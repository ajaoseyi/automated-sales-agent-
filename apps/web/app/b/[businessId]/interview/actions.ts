"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { advanceInterview, draftVersionId, interviewQueue, sql } from "@sa/db";
import { enqueueInterviewStep, enqueueMergeProfile } from "@/lib/jobs";
import { loadDraftProfile } from "@/lib/profile";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export interface InterviewActionState {
  error?: string;
}

class UserError extends Error {}

/** Role check + one RLS-scoped transaction; errors become a message for the chat. */
async function run(businessId: string, label: string, fn: (userId: string) => Promise<void>): Promise<InterviewActionState> {
  try {
    const { user } = await requireEditor(businessId);
    await fn(user.id);
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "That answer isn't valid." };
    console.error(`[interview:${label}] failed:`, e instanceof Error ? e.message : e);
    return { error: "Something went wrong. Please try again." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

/** Start (or resume) the interview over the situations that are missing or only seen in a chat. */
export async function startInterview(businessId: string): Promise<InterviewActionState> {
  return run(businessId, "start", (userId) =>
    tenant(businessId, async (trx) => {
      const active = await trx.selectFrom("interview_sessions").select("id").where("business_id", "=", businessId).where("status", "=", "active").executeTakeFirst();
      if (active) return;
      const p = await loadDraftProfile(trx);
      const queue = interviewQueue(p.situations, p.coverage);
      if (!queue.length) throw new UserError("Nothing is missing — every situation is already covered.");
      const versionId = await draftVersionId(trx, businessId);
      const s = await trx
        .insertInto("interview_sessions")
        .values({ business_id: businessId, profile_version_id: versionId, queue, created_by: userId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await advanceInterview(trx, s.id);
    }),
  );
}

const Answer = z.string().trim().min(1, "Type an answer first.").max(2000, "Please keep it under 2000 characters.");

export async function answerInterview(businessId: string, sessionId: string, text: string): Promise<InterviewActionState> {
  let messageId = "";
  const res = await run(businessId, "answer", () =>
    tenant(businessId, async (trx) => {
      const answer = Answer.parse(text);
      const s = await trx.selectFrom("interview_sessions").select(["status", "current_situation"]).where("id", "=", sessionId).executeTakeFirst();
      if (!s || s.status !== "active" || !s.current_situation) throw new UserError("This interview has finished.");
      const last = await trx.selectFrom("interview_messages").select("role").where("session_id", "=", sessionId).orderBy("created_at", "desc").executeTakeFirst();
      if (last?.role === "owner") throw new UserError("Hang on — still reading your last answer.");
      const m = await trx
        .insertInto("interview_messages")
        .values({ business_id: businessId, session_id: sessionId, role: "owner", situation_key: s.current_situation, text: answer })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.updateTable("interview_sessions").set({ last_error: null, updated_at: sql`now()` }).where("id", "=", sessionId).execute();
      messageId = m.id;
    }),
  );
  if (!res.error && messageId) {
    try {
      await enqueueInterviewStep({ businessId, sessionId, messageId });
    } catch (e) {
      console.error("[interview:answer] enqueue failed:", e instanceof Error ? e.message : e);
      return { error: "Your answer is saved, but the helper couldn't be reached. Refresh in a moment." };
    }
  }
  return res;
}

/** "I'll handle these myself": no rule; the agent hands these chats over. Moves to the next situation. */
export async function skipSituation(businessId: string, sessionId: string): Promise<InterviewActionState> {
  const res = await run(businessId, "skip", () =>
    tenant(businessId, async (trx) => {
      const s = await trx.selectFrom("interview_sessions").select(["status", "current_situation"]).where("id", "=", sessionId).executeTakeFirst();
      if (!s || s.status !== "active" || !s.current_situation) throw new UserError("This interview has finished.");
      await trx.insertInto("interview_messages").values({ business_id: businessId, session_id: sessionId, role: "owner", situation_key: s.current_situation, text: "(Skipped — I'll handle these chats myself.)" }).execute();
      await advanceInterview(trx, sessionId, { skippedKey: s.current_situation });
    }),
  );
  if (!res.error) await enqueueMergeProfile({ businessId }).catch(() => {});
  return res;
}

/** Stop now; whatever is answered stays saved. A new interview picks up what's still missing. */
export async function endInterview(businessId: string, sessionId: string): Promise<InterviewActionState> {
  return run(businessId, "end", () =>
    tenant(businessId, async (trx) => {
      await trx.updateTable("interview_sessions").set({ status: "abandoned", updated_at: sql`now()` }).where("id", "=", sessionId).where("status", "=", "active").execute();
    }),
  );
}

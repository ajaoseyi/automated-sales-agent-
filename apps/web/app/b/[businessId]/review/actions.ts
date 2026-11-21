"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sql, type Tx } from "@sa/db";
import { enqueueEmbedCards } from "@/lib/jobs";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export interface ReviewState {
  error?: string;
}
class UserError extends Error {}

async function run(businessId: string, label: string, fn: (trx: Tx, userId: string) => Promise<void>): Promise<ReviewState> {
  try {
    const { user } = await requireEditor(businessId);
    await tenant(businessId, (trx) => fn(trx, user.id));
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "That isn't valid." };
    console.error(`[review:${label}] failed:`, e instanceof Error ? e.message : e);
    return { error: "Couldn't save. Please try again." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

async function draftId(trx: Tx, businessId: string) {
  const v = await trx.selectFrom("profile_versions").select("id").where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst();
  if (!v) throw new UserError("There's nothing to review yet.");
  return v.id;
}

const Patch = z.object({
  status: z.enum(["approved", "rejected", "draft"]).optional(),
  rule_summary: z.string().trim().min(3, "The rule is too short.").max(1000, "Keep the rule under 1000 characters.").optional(),
  visibility: z.enum(["public", "internal"]).optional(),
});

/** Approve / reject / edit one draft-version card. Editing the wording counts as approving it. */
export async function updateCard(businessId: string, cardId: string, patch: z.input<typeof Patch>): Promise<ReviewState> {
  return run(businessId, "card", async (trx) => {
    const p = Patch.parse(patch);
    if (!/^[0-9a-f-]{36}$/i.test(cardId)) throw new UserError("Unknown rule.");
    const versionId = await draftId(trx, businessId);
    const res = await trx
      .updateTable("protocol_cards")
      .set({
        ...(p.status ? { status: p.status } : {}),
        ...(p.rule_summary ? { rule_summary: p.rule_summary, status: p.status ?? "approved", embedding: null, embedding_model: null } : {}),
        ...(p.visibility ? { visibility: p.visibility } : {}),
        updated_at: sql`now()`,
      })
      .where("id", "=", cardId)
      .where("profile_version_id", "=", versionId)
      .executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw new UserError("That rule has changed — reload the page.");
  });
}

export async function approveAllPending(businessId: string): Promise<ReviewState> {
  return run(businessId, "approve-all", async (trx) => {
    const versionId = await draftId(trx, businessId);
    await trx.updateTable("protocol_cards").set({ status: "approved", updated_at: sql`now()` }).where("profile_version_id", "=", versionId).where("status", "=", "draft").execute();
  });
}

export async function deleteFaq(businessId: string, index: number): Promise<ReviewState> {
  return run(businessId, "faq", async (trx) => {
    const versionId = await draftId(trx, businessId);
    const v = await trx.selectFrom("profile_versions").select("faqs").where("id", "=", versionId).executeTakeFirstOrThrow();
    const faqs = Array.isArray(v.faqs) ? [...v.faqs] : [];
    if (!Number.isInteger(index) || index < 0 || index >= faqs.length) throw new UserError("That FAQ no longer exists.");
    faqs.splice(index, 1);
    await trx.updateTable("profile_versions").set({ faqs: JSON.stringify(faqs) }).where("id", "=", versionId).execute();
  });
}

export async function saveTone(businessId: string, tone: string): Promise<ReviewState> {
  return run(businessId, "tone", async (trx) => {
    const t = z.string().trim().max(600, "Keep it under 600 characters.").parse(tone);
    const versionId = await draftId(trx, businessId);
    await trx.updateTable("profile_versions").set({ tone_summary: t || null }).where("id", "=", versionId).execute();
  });
}

/**
 * Make the draft the live profile the agent uses:
 *  - every rule must be approved or rejected first
 *  - previous live version -> superseded; draft -> approved
 *  - a fresh draft starts as a copy, so later edits don't change the live agent
 *    until the next publish; an active interview moves to the new draft
 *  - approved cards are then embedded in the background
 */
export async function publishProfile(businessId: string): Promise<ReviewState> {
  const res = await run(businessId, "publish", async (trx, userId) => {
    const draft = await trx.selectFrom("profile_versions").selectAll().where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst();
    if (!draft) throw new UserError("There's nothing to publish yet.");
    const counts = await trx
      .selectFrom("protocol_cards")
      .select((eb) => [eb.fn.countAll<string>().as("all"), eb.fn.count<string>("id").filterWhere("status", "=", "draft").as("pending"), eb.fn.count<string>("id").filterWhere("status", "=", "approved").as("approved")])
      .where("profile_version_id", "=", draft.id)
      .executeTakeFirstOrThrow();
    if (Number(counts.pending) > 0) throw new UserError(`Review the ${counts.pending} pending rule${counts.pending === "1" ? "" : "s"} first (approve or reject).`);
    if (Number(counts.approved) === 0) throw new UserError("Approve at least one rule before publishing.");

    await trx.updateTable("profile_versions").set({ status: "superseded" }).where("business_id", "=", businessId).where("status", "=", "approved").execute();
    await trx.updateTable("profile_versions").set({ status: "approved", approved_by: userId, approved_at: sql`now()` }).where("id", "=", draft.id).execute();

    const next = await trx
      .insertInto("profile_versions")
      .values({
        business_id: businessId,
        version: sql<number>`app.next_profile_version(${businessId}::uuid)`,
        status: "draft",
        tone_summary: draft.tone_summary,
        tone_profile: draft.tone_profile === null ? null : JSON.stringify(draft.tone_profile),
        faqs: JSON.stringify(draft.faqs ?? []),
        coverage: JSON.stringify(draft.coverage ?? {}),
        skipped_situations: draft.skipped_situations,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await sql`
      insert into protocol_cards (business_id, profile_version_id, situation_key, title, owner_words, rule_summary, source, source_ref, evidence, visibility, status, embedding, embedding_model)
      select business_id, ${next.id}::uuid, situation_key, title, owner_words, rule_summary, source, source_ref, evidence, visibility, status, embedding, embedding_model
        from protocol_cards where profile_version_id = ${draft.id}::uuid`.execute(trx);
    await trx.updateTable("interview_sessions").set({ profile_version_id: next.id }).where("business_id", "=", businessId).where("status", "=", "active").execute();
  });
  if (!res.error) await enqueueEmbedCards({ businessId }).catch((e) => console.error("[review:publish] embed enqueue failed:", e.message));
  return res;
}

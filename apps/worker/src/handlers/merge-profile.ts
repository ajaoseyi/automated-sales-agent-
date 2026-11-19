import { draftVersionId, type BusinessJob, type Db, type DocumentExtraction, type Tx } from "@sa/db";
import { businessHandler } from "../handler";
import { mergeProfile } from "../extract/merge";

/**
 * Rebuild the draft profile from everything known so far: every read document
 * plus the owner's form answers. Runs in one transaction as the system actor,
 * which RLS limits to DRAFT profile versions and DRAFT cards.
 *
 * Document cards still in draft are replaced wholesale (so a deleted or
 * re-read document drops its old cards); cards the owner has already reviewed
 * are kept and not duplicated.
 */
export function mergeProfileHandler(db: Db) {
  return businessHandler<BusinessJob>(db, async ({ job, tx }) => {
    await tx((trx) => merge(trx, job.data.businessId));
  });
}

export async function merge(trx: Tx, businessId: string) {
  const versionId = await draftVersionId(trx, businessId);

  const situations = await trx.selectFrom("situations").select(["key", "situation", "is_supporting"]).orderBy("sort_order").execute();
  const own = await trx
    .selectFrom("protocol_cards")
    .select(["situation_key", "source"])
    .where("profile_version_id", "=", versionId)
    .where("source", "in", ["form", "interview"])
    .where("status", "!=", "rejected")
    .where("situation_key", "is not", null)
    .execute();
  const version = await trx.selectFrom("profile_versions").select("skipped_situations").where("id", "=", versionId).executeTakeFirstOrThrow();
  const docs = await trx
    .selectFrom("documents")
    .select(["id", "original_name", "extraction"])
    .where("extraction_status", "=", "done")
    .where("extraction", "is not", null)
    .orderBy("created_at")
    .execute();
  const reviewed = await trx
    .selectFrom("protocol_cards")
    .select(["source_ref", "situation_key", "owner_words"])
    .where("profile_version_id", "=", versionId)
    .where("source", "=", "document")
    .where("status", "!=", "draft")
    .execute();

  const result = mergeProfile({
    situations,
    formKeys: new Set(own.filter((c) => c.source === "form").map((c) => c.situation_key!)),
    interviewKeys: new Set(own.filter((c) => c.source === "interview").map((c) => c.situation_key!)),
    skipped: new Set(version.skipped_situations),
    docs: docs.map((d) => ({ id: d.id, name: d.original_name, extraction: d.extraction as DocumentExtraction })),
    reviewed,
  });

  await trx.deleteFrom("protocol_cards").where("profile_version_id", "=", versionId).where("source", "=", "document").where("status", "=", "draft").execute();
  if (result.cards.length) {
    await trx
      .insertInto("protocol_cards")
      .values(result.cards.map((c) => ({ ...c, business_id: businessId, profile_version_id: versionId, source: "document" as const, status: "draft" as const })))
      .execute();
  }
  await trx
    .updateTable("profile_versions")
    .set({
      coverage: JSON.stringify(result.coverage),
      faqs: JSON.stringify(result.faqs),
      ...(result.tone ? { tone_summary: result.tone.summary, tone_profile: JSON.stringify(result.tone.profile) } : {}),
    })
    .where("id", "=", versionId)
    .execute();
  return { versionId, ...result };
}

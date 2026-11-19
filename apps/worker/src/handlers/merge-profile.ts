import { sql, type BusinessJob, type Db, type DocumentExtraction, type Tx } from "@sa/db";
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
  const versionId = await draftVersion(trx, businessId);

  const situations = await trx.selectFrom("situations").select(["key", "situation", "is_supporting"]).orderBy("sort_order").execute();
  const form = await trx
    .selectFrom("protocol_cards")
    .select("situation_key")
    .where("profile_version_id", "=", versionId)
    .where("source", "=", "form")
    .where("situation_key", "is not", null)
    .execute();
  const docs = await trx
    .selectFrom("documents")
    .select(["id", "original_name", "extraction"])
    .where("extraction_status", "=", "done")
    .where("extraction", "is not", null)
    .orderBy("created_at")
    .execute();
  const reviewed = await trx
    .selectFrom("protocol_cards")
    .select(["source_ref", "situation_key", "rule_summary"])
    .where("source", "=", "document")
    .where("status", "!=", "draft")
    .execute();

  const result = mergeProfile({
    situations,
    formKeys: new Set(form.map((f) => f.situation_key!)),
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

/** The business's draft profile version, created if missing (safe against a concurrent create). */
async function draftVersion(trx: Tx, businessId: string): Promise<string> {
  const found = await trx.selectFrom("profile_versions").select("id").where("status", "=", "draft").executeTakeFirst();
  if (found) return found.id;
  await trx
    .insertInto("profile_versions")
    .values({
      business_id: businessId,
      version: sql<number>`app.next_profile_version(${businessId}::uuid)`,
      status: "draft",
    })
    .onConflict((oc) => oc.column("business_id").where("status", "=", "draft").doNothing())
    .execute();
  return (await trx.selectFrom("profile_versions").select("id").where("status", "=", "draft").executeTakeFirstOrThrow()).id;
}

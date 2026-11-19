import { sql, type Db, type Tx } from "../client";
import { DEFAULT_ESCALATION_RULES, naira, newSandboxToken } from "../business";
import { CARLOT_BUSINESS_ID, CARLOT_HANDOFF_CONTACT, carlotBusiness, carlotLimits, carlotProducts, carlotProtocols, carlotZones } from "./carlot";

const FALLBACK_OWNER = { id: "carlot-owner", name: "Carlot Owner", email: "carlot-owner@example.com" };

/**
 * Fill the Carlot business with its onboarding answers. Runs as the OWNER role
 * (bypasses RLS). Target: `businessId` if given, else the one business named
 * "Carlot", else a new one (owned by `ownerEmail`'s user, or a placeholder).
 *
 * Re-runnable. It overwrites what onboarding owns (basics, products, zones,
 * limits, handoff contact, the draft's form answers) and keeps everything
 * else: id, members, documents, uploads key, approved profile versions.
 * Onboarding is left open so the owner can review each step and press Finish.
 */
export async function seedCarlot(
  ownerDb: Db,
  opts: { businessId?: string; ownerEmail?: string } = {},
): Promise<{ businessId: string; created: boolean; sandboxToken: string }> {
  const sandbox = newSandboxToken();
  return ownerDb.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor', 'seed', true)`.execute(trx);

    let businessId = opts.businessId;
    if (!businessId) {
      const named = await trx.selectFrom("businesses").select("id").where(sql`lower(name)`, "=", "carlot").execute();
      if (named.length > 1) throw new Error(`Found ${named.length} businesses named Carlot; set CARLOT_BUSINESS_ID to pick one.`);
      businessId = named[0]?.id;
    }
    const created = !businessId;
    if (!businessId) {
      businessId = CARLOT_BUSINESS_ID;
      await trx.insertInto("businesses").values({ id: businessId, name: carlotBusiness.name }).execute();
      await trx.insertInto("memberships").values({ business_id: businessId, user_id: await ownerId(trx, opts.ownerEmail), role: "owner" }).execute();
    }
    const id = businessId;

    const b = carlotBusiness;
    const current = await trx.selectFrom("businesses").select("identity").where("id", "=", id).executeTakeFirstOrThrow();
    await trx
      .updateTable("businesses")
      .set({
        name: b.name,
        category: b.category,
        where_when: b.where_when,
        locations: b.locations,
        hours: JSON.stringify(b.hours),
        about: b.about,
        vision: b.vision,
        mission: b.mission,
        identity: JSON.stringify({ ...((current.identity ?? {}) as Record<string, unknown>), ...b.identity }),
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();

    await trx.deleteFrom("products").where("business_id", "=", id).execute();
    await trx
      .insertInto("products")
      .values(carlotProducts.map((p) => ({ business_id: id, name: p.name, variant: p.variant, price_kobo: naira(p.price), in_stock: p.in_stock, description: p.description })))
      .execute();

    await trx.deleteFrom("delivery_zones").where("business_id", "=", id).execute();
    await trx.insertInto("delivery_zones").values(carlotZones.map((z) => ({ ...z, business_id: id }))).execute();

    await trx
      .insertInto("business_limits")
      .values({ business_id: id, ...carlotLimits })
      .onConflict((oc) => oc.column("business_id").doUpdateSet({ ...carlotLimits, updated_at: sql`now()` }))
      .execute();

    // Handoff step: default rules on, with the contact set.
    await trx
      .insertInto("escalation_rules")
      .values(DEFAULT_ESCALATION_RULES.map((r) => ({ ...r, business_id: id, source: "default" as const, escalation_contact: CARLOT_HANDOFF_CONTACT })))
      .onConflict((oc) => oc.columns(["business_id", "key"]).doNothing())
      .execute();
    await trx.updateTable("escalation_rules").set({ escalation_contact: CARLOT_HANDOFF_CONTACT }).where("business_id", "=", id).where("status", "=", "approved").execute();

    // Protocols step: one form card per situation on the draft profile version.
    const versionId = await draftVersion(trx, id);
    await trx.deleteFrom("protocol_cards").where("profile_version_id", "=", versionId).where("source", "=", "form").execute();
    const situations = await trx.selectFrom("situations").select(["key", "situation"]).execute();
    const cards = situations
      .filter((s) => carlotProtocols[s.key])
      .map((s) => ({
        business_id: id,
        profile_version_id: versionId,
        situation_key: s.key,
        title: s.situation,
        owner_words: carlotProtocols[s.key]!,
        rule_summary: carlotProtocols[s.key]!,
        source: "form" as const,
        source_ref: "onboarding",
        status: "draft" as const,
      }));
    if (cards.length) await trx.insertInto("protocol_cards").values(cards).execute();

    await trx.insertInto("sandbox_links").values({ business_id: id, token_hash: sandbox.hash, label: "Carlot link (seed)" }).execute();
    return { businessId: id, created, sandboxToken: sandbox.token };
  });
}

/** The user with this email, or a placeholder owner. */
async function ownerId(trx: Tx, email?: string): Promise<string> {
  const e = email?.trim().toLowerCase() || FALLBACK_OWNER.email;
  const found = await trx.selectFrom("user").select("id").where(sql`lower(email)`, "=", e).executeTakeFirst();
  if (found) return found.id;
  await trx
    .insertInto("user")
    .values({ id: FALLBACK_OWNER.id, name: FALLBACK_OWNER.name, email: e, emailVerified: true })
    .onConflict((oc) => oc.column("id").doUpdateSet({ email: e }))
    .execute();
  return FALLBACK_OWNER.id;
}

/** Same rule as the onboarding action: one draft per business, created on first use. */
async function draftVersion(trx: Tx, businessId: string): Promise<string> {
  const found = await trx.selectFrom("profile_versions").select("id").where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst();
  if (found) return found.id;
  const { max } = await trx.selectFrom("profile_versions").select((eb) => eb.fn.max("version").as("max")).where("business_id", "=", businessId).executeTakeFirstOrThrow();
  const row = await trx
    .insertInto("profile_versions")
    .values({ business_id: businessId, version: Number(max ?? 0) + 1, status: "draft" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export { CARLOT_BUSINESS_ID };

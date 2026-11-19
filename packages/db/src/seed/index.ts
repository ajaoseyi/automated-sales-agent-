import { sql, type Db } from "../client";
import { DEFAULT_ESCALATION_RULES, naira, newSandboxToken } from "../business";
import { DEMO_BUSINESS_ID, demoBank, demoBusiness, demoLimits, demoProducts, demoUsers, demoZones } from "./demo";

/**
 * (Re)create the fictional demo business. Runs as the OWNER role (bypasses RLS),
 * so it is only ever called from the seed CLI and tests. Idempotent: deletes
 * the demo business (cascade) and recreates it.
 * Returns the raw sandbox token (only shown once; the DB stores its hash).
 */
export async function seedDemo(ownerDb: Db, opts: { ownerEmail?: string } = {}): Promise<{ businessId: string; sandboxToken: string }> {
  const users = { ...demoUsers, owner: { ...demoUsers.owner, email: opts.ownerEmail || demoUsers.owner.email } };
  const sandbox = newSandboxToken();

  await ownerDb.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor', 'seed', true)`.execute(trx);

    for (const u of Object.values(users)) {
      await trx
        .insertInto("user")
        .values({ id: u.id, name: u.name, email: u.email, emailVerified: true })
        .onConflict((oc) => oc.column("id").doUpdateSet({ name: u.name, email: u.email }))
        .execute();
    }

    await trx.deleteFrom("businesses").where("id", "=", DEMO_BUSINESS_ID).execute();
    await trx
      .insertInto("businesses")
      .values({
        id: DEMO_BUSINESS_ID,
        name: demoBusiness.name,
        category: demoBusiness.category,
        locations: demoBusiness.locations,
        hours: JSON.stringify(demoBusiness.hours),
        about: demoBusiness.about,
        vision: demoBusiness.vision,
        mission: demoBusiness.mission,
        identity: JSON.stringify(demoBusiness.identity),
        onboarding_completed_at: new Date(),
      })
      .execute();

    await trx
      .insertInto("memberships")
      .values([
        { business_id: DEMO_BUSINESS_ID, user_id: users.owner.id, role: "owner" },
        { business_id: DEMO_BUSINESS_ID, user_id: users.admin.id, role: "admin" },
        { business_id: DEMO_BUSINESS_ID, user_id: users.team.id, role: "team_member" },
      ])
      .execute();

    await trx
      .insertInto("products")
      .values(
        demoProducts.map((p) => ({
          business_id: DEMO_BUSINESS_ID,
          name: p.name,
          variant: p.variant,
          price_kobo: naira(p.price),
          in_stock: p.in_stock,
          description: p.description,
        })),
      )
      .execute();

    await trx.insertInto("delivery_zones").values(demoZones.map((z) => ({ ...z, business_id: DEMO_BUSINESS_ID }))).execute();
    await trx.insertInto("business_limits").values({ business_id: DEMO_BUSINESS_ID, ...demoLimits }).execute();
    await trx.insertInto("bank_details").values({ business_id: DEMO_BUSINESS_ID, ...demoBank }).execute();
    await trx
      .insertInto("escalation_rules")
      .values(DEFAULT_ESCALATION_RULES.map((r) => ({ ...r, business_id: DEMO_BUSINESS_ID, source: "default" as const })))
      .execute();
    await trx
      .insertInto("sandbox_links")
      .values({ business_id: DEMO_BUSINESS_ID, token_hash: sandbox.hash, label: "Demo link (seed)" })
      .execute();
  });

  return { businessId: DEMO_BUSINESS_ID, sandboxToken: sandbox.token };
}

export { DEMO_BUSINESS_ID, demoUsers };
export { seedCarlot, CARLOT_BUSINESS_ID } from "./carlot-seed";

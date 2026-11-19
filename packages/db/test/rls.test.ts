/**
 * RLS / tenancy tests. Run against a real Postgres (TEST_DATABASE_URL, via the
 * SSH tunnel). They migrate the test DB, seed the demo business (A) and a
 * second business (B), then prove isolation through the app role.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import {
  createDb,
  naira,
  removeMember,
  resolveSandboxToken,
  withSystem,
  withTenant,
  type Db,
} from "../src/index";
import { loadEnv } from "../src/env";
import { migrate } from "../src/migrate";
import { DEMO_BUSINESS_ID as A, demoUsers, seedDemo } from "../src/seed/index";

loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;

const B = "00000000-0000-4000-8000-0000000000b0";
const B_OWNER = "test-b-owner";
const A_OWNER = demoUsers.owner.id;
const A_ADMIN = demoUsers.admin.id;
const A_TEAM = demoUsers.team.id;

describe.skipIf(!APP_URL || !OWNER_URL)("row-level security", () => {
  let app: Db;
  let owner: Db;
  let sandboxToken: string;

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 4 }).db;

    ({ sandboxToken } = await seedDemo(owner));

    // Business B with its own owner and a product, created as the DB owner.
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.insertInto("user").values({ id: B_OWNER, name: "B Owner", email: "b-owner@example.com" })
        .onConflict((oc) => oc.column("id").doNothing()).execute();
      await trx.deleteFrom("businesses").where("id", "=", B).execute();
      await trx.insertInto("businesses").values({ id: B, name: "Business B (test)" }).execute();
      await trx.insertInto("memberships").values({ business_id: B, user_id: B_OWNER, role: "owner" }).execute();
      await trx.insertInto("products").values({ business_id: B, name: "B secret product", price_kobo: naira(999) }).execute();
      await trx.insertInto("business_limits").values({ business_id: B, max_discount_pct: 50, approval_threshold_kobo: 1 }).execute();
    });
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
    await owner?.destroy();
  });

  // ---------------------------------------------------------------- app path
  it("a member sees only their own business's rows, even without a WHERE clause", async () => {
    const rows = await withTenant(app, { userId: A_OWNER, businessId: A }, (trx) =>
      trx.selectFrom("products").select(["business_id"]).execute(),
    );
    expect(rows.length).toBe(15);
    expect(new Set(rows.map((r) => r.business_id))).toEqual(new Set([A]));
  });

  it("a member of A cannot read B's rows, even when setting app.business_id = B", async () => {
    const result = await withTenant(app, { userId: A_OWNER, businessId: B }, async (trx) => ({
      products: await trx.selectFrom("products").selectAll().execute(),
      business: await trx.selectFrom("businesses").selectAll().where("id", "=", B).execute(),
      limits: await trx.selectFrom("business_limits").selectAll().execute(),
      members: await trx.selectFrom("memberships").selectAll().where("business_id", "=", B).execute(),
    }));
    expect(result.products).toHaveLength(0);
    expect(result.business).toHaveLength(0);
    expect(result.limits).toHaveLength(0);
    expect(result.members).toHaveLength(0);
  });

  it("a member of A cannot write into B", async () => {
    await expect(
      withTenant(app, { userId: A_OWNER, businessId: B }, (trx) =>
        trx.insertInto("products").values({ business_id: B, name: "x", price_kobo: 1 }).execute(),
      ),
    ).rejects.toThrow(/row-level security/);
    const updated = await withTenant(app, { userId: A_OWNER, businessId: B }, (trx) =>
      trx.updateTable("products").set({ price_kobo: 1 }).where("business_id", "=", B).executeTakeFirst(),
    );
    expect(Number(updated.numUpdatedRows)).toBe(0);
  });

  it("with no request context set, the app role sees nothing", async () => {
    const rows = await app.selectFrom("products").selectAll().execute();
    expect(rows).toHaveLength(0);
    const biz = await app.selectFrom("businesses").selectAll().execute();
    expect(biz).toHaveLength(0);
  });

  // ---------------------------------------------------------- background job
  it("a background job for A cannot read B's rows", async () => {
    const result = await withSystem(app, { businessId: A }, async (trx) => ({
      all: await trx.selectFrom("products").select("business_id").execute(),
      b: await trx.selectFrom("products").selectAll().where("business_id", "=", B).execute(),
      bLimits: await trx.selectFrom("business_limits").selectAll().where("business_id", "=", B).execute(),
    }));
    expect(result.all.length).toBe(15);
    expect(result.all.every((r) => r.business_id === A)).toBe(true);
    expect(result.b).toHaveLength(0);
    expect(result.bLimits).toHaveLength(0);
  });

  it("a background job can read limits (for check_discount) but never write sensitive tables", async () => {
    const limits = await withSystem(app, { businessId: A }, (trx) =>
      trx.selectFrom("business_limits").select("max_discount_pct").executeTakeFirst(),
    );
    expect(Number(limits?.max_discount_pct)).toBe(10);

    const priceUpdate = await withSystem(app, { businessId: A }, (trx) =>
      trx.updateTable("products").set({ price_kobo: 1 }).executeTakeFirst(),
    );
    expect(Number(priceUpdate.numUpdatedRows)).toBe(0);

    const limitUpdate = await withSystem(app, { businessId: A }, (trx) =>
      trx.updateTable("business_limits").set({ max_discount_pct: 90 }).executeTakeFirst(),
    );
    expect(Number(limitUpdate.numUpdatedRows)).toBe(0);

    await expect(
      withSystem(app, { businessId: A }, (trx) =>
        trx.insertInto("memberships").values({ business_id: A, user_id: B_OWNER, role: "owner" }).execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("a background job cannot read bank details", async () => {
    const rows = await withSystem(app, { businessId: A }, (trx) => trx.selectFrom("bank_details").selectAll().execute());
    expect(rows).toHaveLength(0);
  });

  it("a background job can only create DRAFT protocol cards and suggested rules", async () => {
    await withSystem(app, { businessId: A }, async (trx) => {
      const pv = await trx.insertInto("profile_versions").values({ business_id: A, version: 1, status: "draft" })
        .returning("id").executeTakeFirstOrThrow();
      await trx.insertInto("protocol_cards").values({
        business_id: A, profile_version_id: pv.id, title: "t", owner_words: "w", rule_summary: "r", source: "document",
      }).execute();
    });
    await expect(
      withSystem(app, { businessId: A }, async (trx) => {
        const pv = await trx.selectFrom("profile_versions").select("id").executeTakeFirstOrThrow();
        await trx.insertInto("protocol_cards").values({
          business_id: A, profile_version_id: pv.id, title: "t", owner_words: "w", rule_summary: "r", source: "document", status: "approved",
        }).execute();
      }),
    ).rejects.toThrow(/row-level security/);
    await owner.deleteFrom("profile_versions").where("business_id", "=", A).execute();
  });

  // ------------------------------------------------------------------ roles
  it("team members cannot change catalog or limits, but can reply in chats", async () => {
    const upd = await withTenant(app, { userId: A_TEAM, businessId: A }, (trx) =>
      trx.updateTable("products").set({ price_kobo: 1 }).executeTakeFirst(),
    );
    expect(Number(upd.numUpdatedRows)).toBe(0);

    await withTenant(app, { userId: A_TEAM, businessId: A }, async (trx) => {
      const c = await trx.insertInto("customers").values({ business_id: A, channel: "sandbox", channel_user_id: "t-1" })
        .returning("id").executeTakeFirstOrThrow();
      const conv = await trx.insertInto("conversations").values({ business_id: A, customer_id: c.id, channel: "sandbox" })
        .returning("id").executeTakeFirstOrThrow();
      await trx.insertInto("messages").values({
        business_id: A, conversation_id: conv.id, direction: "outbound", sender: "human", sender_user_id: A_TEAM, text: "hi",
      }).execute();
    });
  });

  // ------------------------------------------------------- MCP connections
  it("only owner/admin manage MCP connections; system reads them and only logs tool calls", async () => {
    const conn = await withTenant(app, { userId: A_ADMIN, businessId: A }, async (trx) => {
      await trx.deleteFrom("mcp_connections").where("url", "=", "https://rls-test.example.com/mcp").execute();
      const c = await trx.insertInto("mcp_connections").values({ business_id: A, name: "RLS test", url: "https://rls-test.example.com/mcp" })
        .returning("id").executeTakeFirstOrThrow();
      await trx.insertInto("mcp_tools").values({ business_id: A, connection_id: c.id, name: "t", definition_hash: "h", read_only: true }).execute();
      return c.id;
    });
    const asTeam = <T,>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, { userId: A_TEAM, businessId: A }, fn);
    await expect(asTeam((trx) => trx.insertInto("mcp_connections").values({ business_id: A, name: "x", url: "https://x.example.com" }).execute())).rejects.toThrow(/row-level security/);
    const enabled = await asTeam((trx) => trx.updateTable("mcp_tools").set({ enabled: true }).where("connection_id", "=", conn).executeTakeFirst());
    expect(Number(enabled.numUpdatedRows)).toBe(0);

    await withSystem(app, { businessId: A }, async (trx) => {
      expect(await trx.selectFrom("mcp_tools").select("name").where("connection_id", "=", conn).execute()).toHaveLength(1);
      await trx.insertInto("tool_calls").values({ business_id: A, connection_id: conn, tool_name: "t", ok: true, duration_ms: 5 }).execute();
    });
    await expect(withSystem(app, { businessId: A }, (trx) => trx.updateTable("mcp_tools").set({ enabled: true }).where("connection_id", "=", conn).execute().then((r) => {
      if (Number(r[0]!.numUpdatedRows) === 0) throw new Error("row-level security: no rows updated");
    }))).rejects.toThrow(/row-level security/);

    const other = await withTenant(app, { userId: B_OWNER, businessId: B }, (trx) => trx.selectFrom("mcp_connections").selectAll().execute());
    expect(other).toHaveLength(0);
    await withTenant(app, { userId: A_ADMIN, businessId: A }, (trx) => trx.deleteFrom("mcp_connections").where("id", "=", conn).execute());
  });

  // ------------------------------------------------------- onboarding (M2)
  it("team members cannot add products, zones, documents or protocol answers", async () => {
    const asTeam = <T,>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, { userId: A_TEAM, businessId: A }, fn);
    await expect(asTeam((trx) => trx.insertInto("products").values({ business_id: A, name: "x", price_kobo: 1 }).execute())).rejects.toThrow(/row-level security/);
    await expect(asTeam((trx) => trx.insertInto("delivery_zones").values({ business_id: A, zone: "x", fee_kobo: 1 }).execute())).rejects.toThrow(/row-level security/);
    await expect(asTeam((trx) => trx.insertInto("documents").values({
      business_id: A, storage_path: `${A}/x`, original_name: "x.txt", type: "txt", mime_type: "text/plain", size_bytes: 1,
    }).execute())).rejects.toThrow(/row-level security/);
    await expect(asTeam((trx) => trx.insertInto("profile_versions").values({ business_id: A, version: 99, status: "draft" }).execute())).rejects.toThrow(/row-level security/);
    const del = await asTeam((trx) => trx.deleteFrom("delivery_zones").executeTakeFirst());
    expect(Number(del.numDeletedRows)).toBe(0);
  });

  it("an admin can save onboarding answers as draft form cards, one per situation", async () => {
    const asAdmin = <T,>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, { userId: A_ADMIN, businessId: A }, fn);
    const versionId = await asAdmin(async (trx) => {
      const v = await trx.insertInto("profile_versions").values({ business_id: A, version: 1, status: "draft" }).returning("id").executeTakeFirstOrThrow();
      const card = { business_id: A, profile_version_id: v.id, situation_key: "refund_request", title: "Refund", source: "form" as const, status: "draft" as const };
      await trx.insertInto("protocol_cards").values({ ...card, owner_words: "3 days", rule_summary: "3 days" }).execute();
      await trx.insertInto("protocol_cards").values({ ...card, owner_words: "7 days", rule_summary: "7 days" })
        .onConflict((oc) => oc.columns(["profile_version_id", "situation_key"]).where("source", "=", "form").doUpdateSet({ owner_words: "7 days" }))
        .execute();
      return v.id;
    });
    const rows = await asAdmin((trx) => trx.selectFrom("protocol_cards").select("owner_words").where("profile_version_id", "=", versionId).execute());
    expect(rows).toEqual([{ owner_words: "7 days" }]);
    // Only one draft version per business.
    await expect(asAdmin((trx) => trx.insertInto("profile_versions").values({ business_id: A, version: 2, status: "draft" }).execute()))
      .rejects.toThrow(/profile_versions_one_draft/);
  });

  it("documents of one business are invisible to another business's owner", async () => {
    await withTenant(app, { userId: A_OWNER, businessId: A }, (trx) =>
      trx.insertInto("documents").values({
        business_id: A, storage_path: `${A}/00000000-0000-4000-8000-000000000001`, original_name: "a-policy.txt", type: "txt", mime_type: "text/plain", size_bytes: 10,
      }).execute(),
    );
    const seenByB = await withTenant(app, { userId: B_OWNER, businessId: A }, (trx) => trx.selectFrom("documents").selectAll().execute());
    expect(seenByB).toHaveLength(0);
    const seenByBOwn = await withTenant(app, { userId: B_OWNER, businessId: B }, (trx) => trx.selectFrom("documents").selectAll().execute());
    expect(seenByBOwn).toHaveLength(0);
  });

  it("only the owner can change bank details, and each change is audited", async () => {
    const byAdmin = await withTenant(app, { userId: A_ADMIN, businessId: A }, (trx) =>
      trx.updateTable("bank_details").set({ account_number: "1111111111" }).executeTakeFirst(),
    );
    expect(Number(byAdmin.numUpdatedRows)).toBe(0);

    const byOwner = await withTenant(app, { userId: A_OWNER, businessId: A }, (trx) =>
      trx.updateTable("bank_details").set({ account_number: "2222222222" }).executeTakeFirst(),
    );
    expect(Number(byOwner.numUpdatedRows)).toBe(1);

    const audit = await withTenant(app, { userId: A_OWNER, businessId: A }, (trx) =>
      trx.selectFrom("audit_log").selectAll().where("object", "=", "bank_details").where("action", "=", "UPDATE").execute(),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toBe(A_OWNER);
    expect((audit[0]!.before as { account_number: string }).account_number).toBe("0000000000");
    expect((audit[0]!.after as { account_number: string }).account_number).toBe("2222222222");
  });

  it("audit log cannot be written or edited by the app role", async () => {
    await expect(
      withTenant(app, { userId: A_OWNER, businessId: A }, (trx) =>
        trx.insertInto("audit_log").values({ business_id: A, action: "x", object: "y" }).execute(),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(app, { userId: A_OWNER, businessId: A }, (trx) => trx.deleteFrom("audit_log").execute()),
    ).rejects.toThrow(/permission denied/);
  });

  it("removing a member revokes access immediately (membership + sessions)", async () => {
    const victim = "test-removed-member";
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.insertInto("user").values({ id: victim, name: "Temp", email: "temp@example.com" })
        .onConflict((oc) => oc.column("id").doNothing()).execute();
      await trx.insertInto("memberships").values({ business_id: A, user_id: victim, role: "team_member" })
        .onConflict((oc) => oc.columns(["business_id", "user_id"]).doNothing()).execute();
      await trx.insertInto("session").values({ id: "s-temp", token: "tok-temp", userId: victim, expiresAt: new Date(Date.now() + 3600_000) })
        .onConflict((oc) => oc.column("id").doNothing()).execute();
    });

    const before = await withTenant(app, { userId: victim, businessId: A }, (trx) => trx.selectFrom("products").select("id").execute());
    expect(before.length).toBe(15);

    // Admin may remove a team member.
    await withTenant(app, { userId: A_ADMIN, businessId: A }, (trx) => removeMember(trx, A, victim));

    const after = await withTenant(app, { userId: victim, businessId: A }, (trx) => trx.selectFrom("products").select("id").execute());
    expect(after).toHaveLength(0);
    const sessions = await app.selectFrom("session").select("id").where("userId", "=", victim).execute();
    expect(sessions).toHaveLength(0);
  });

  it("admins cannot remove the owner", async () => {
    await expect(
      withTenant(app, { userId: A_ADMIN, businessId: A }, (trx) => removeMember(trx, A, A_OWNER)),
    ).rejects.toThrow(/forbidden/);
  });

  it("sandbox tokens resolve to their business only while not revoked", async () => {
    expect(await resolveSandboxToken(app, sandboxToken)).toBe(A);
    expect(await resolveSandboxToken(app, "not-a-real-token-123456")).toBeNull();
  });

  // ------------------------------------------------------ cannot bypass RLS
  describe("the app's database role cannot bypass RLS", () => {
    it("is not superuser, has NOBYPASSRLS, and owns no tables", async () => {
      const { rows } = await sql<{ rolsuper: boolean; rolbypassrls: boolean; owned: string }>`
        select r.rolsuper, r.rolbypassrls,
          (select count(*) from pg_tables t where t.schemaname = 'public' and t.tableowner = current_user)::text as owned
        from pg_roles r where r.rolname = current_user`.execute(app);
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, owned: "0" });
    });

    it("cannot disable RLS on a table", async () => {
      await expect(sql`alter table products disable row level security`.execute(app)).rejects.toThrow(/must be owner/);
    });

    it("cannot switch to the owner role", async () => {
      const { rows } = await sql<{ owner: string }>`select tableowner as owner from pg_tables where tablename = 'products'`.execute(app);
      await expect(sql.raw(`set role ${rows[0]!.owner}`).execute(app)).rejects.toThrow(/permission denied/);
    });

    it("turning row_security off errors instead of bypassing", async () => {
      await expect(
        app.transaction().execute(async (trx) => {
          await sql`set local row_security = off`.execute(trx);
          return trx.selectFrom("products").selectAll().execute();
        }),
      ).rejects.toThrow(/row-level security/);
    });

    it("cannot use session_replication_role to skip triggers", async () => {
      await expect(sql`set session_replication_role = replica`.execute(app)).rejects.toThrow(/permission denied/);
    });

    it("every business-scoped table has RLS enabled", async () => {
      const { rows } = await sql<{ table_name: string }>`
        select c.table_name from information_schema.columns c
        join pg_class k on k.relname = c.table_name
        join pg_namespace n on n.oid = k.relnamespace and n.nspname = 'public'
        where c.table_schema = 'public' and c.column_name = 'business_id' and not k.relrowsecurity`.execute(owner);
      expect(rows.map((r) => r.table_name)).toEqual([]);
    });
  });
});

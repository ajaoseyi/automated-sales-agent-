/**
 * Hand-back sweep and push subscriptions against the test database.
 * No model calls: ALLOW_REAL_DATA_ON_FREE_TIER is off, so the ending check
 * falls back to "open" unless the quick rule decides.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PgBoss } from "pg-boss";
import { beginHumanReply, createDb, keepChat, recordInboundMessage, sql, withSystem, withTenant, withUser, type Db } from "@sa/db";
import { loadEnv } from "@sa/db/env";
import { migrate } from "@sa/db/migrate";
import { DEMO_BUSINESS_ID as A, demoUsers, seedDemo } from "@sa/db/seed";
import { handbackSweepHandler } from "../src/handlers/handback-sweep";

loadEnv();
process.env.ALLOW_REAL_DATA_ON_FREE_TIER = "false";
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const PN = "TESTPN-HANDBACK";
const TEAM = demoUsers.team.id;

describe.skipIf(!APP_URL || !OWNER_URL)("hand-back sweep (db)", () => {
  let app: Db;
  let owner: Db;
  let sent: { name: string; data: Record<string, unknown> }[] = [];
  const boss = { send: async (name: string, data: Record<string, unknown>) => { sent.push({ name, data }); return "id"; } } as unknown as PgBoss;
  const runSweep = () => handbackSweepHandler(app, boss)();
  const asSeed = (q: (trx: any) => Promise<unknown>) =>
    owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await q(trx);
    });
  const convo = (id: string) => owner.selectFrom("conversations").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const base = `23481${Date.now().toString().slice(-8)}`;
  let n = 0;
  /** A chat the agent handed over `hoursAgo`, whose last message is the customer's. */
  async function pausedChat(lastText: string, hoursAgo: number) {
    const wa = `${base.slice(0, -1)}${n++}`;
    const r = await withSystem(app, { businessId: A }, (trx) =>
      recordInboundMessage(trx, A, { provider: "whatsapp_cloud", channel: "whatsapp", externalAccountId: PN, channelUserId: wa, customerName: "Hand Back", text: lastText, channelMessageId: `wamid.hb.${wa}` }),
    );
    await asSeed((trx) =>
      trx
        .updateTable("conversations")
        .set({ status: "paused_for_human", paused_by: "escalation", escalation_reason: "test", paused_at: sql`now() - make_interval(hours => ${hoursAgo})`, last_inbound_at: sql`now() - interval '1 hour'`, handoff_notified_at: sql`now()` })
        .where("id", "=", r!.conversationId)
        .execute(),
    );
    return r!;
  }

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 3 }).db;
    await seedDemo(owner);
    await asSeed(async (trx) => {
      // Older paused chats in the shared test DB would otherwise be swept too.
      await trx.updateTable("conversations").set({ status: "closed" }).where("status", "=", "paused_for_human").execute();
      await trx.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
      await trx.insertInto("channel_accounts").values({ business_id: A, provider: "whatsapp_cloud", external_id: PN, label: "handback test" }).execute();
    });
  }, 120_000);

  afterAll(async () => {
    await asSeed(async (trx) => {
      await trx.deleteFrom("customers").where("channel_user_id", "like", `${base.slice(0, -1)}%`).execute();
      await trx.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
      await trx.deleteFrom("push_subscriptions").where("endpoint", "like", "https://push.example/%").execute();
    });
    await app?.destroy();
    await owner?.destroy();
  });

  it("leaves a chat alone before 12 hours", async () => {
    sent = [];
    const r = await pausedChat("Can I get a refund?", 11);
    await runSweep();
    expect((await convo(r.conversationId)).handback_reminded_at).toBeNull();
    expect(sent.filter((s) => s.data.conversationId === r.conversationId)).toEqual([]);
  });

  it("at 12 h sends the reminder; 2 h later the AI takes over and answers the waiting customer", async () => {
    sent = [];
    const r = await pausedChat("Is anyone there?", 13);
    await runSweep();
    const c1 = await convo(r.conversationId);
    expect(c1.status).toBe("paused_for_human");
    expect(c1.handback_reminded_at).not.toBeNull();
    expect(sent.find((s) => s.data.conversationId === r.conversationId)).toMatchObject({ name: "notify-handoff", data: { kind: "reminder" } });

    // A second run in the same window does nothing new.
    sent = [];
    await runSweep();
    expect(sent.filter((s) => s.data.conversationId === r.conversationId)).toEqual([]);

    await owner.updateTable("conversations").set({ handback_reminded_at: sql`now() - interval '2 hours 5 minutes'` }).where("id", "=", r.conversationId).execute();
    await runSweep();
    const c2 = await convo(r.conversationId);
    expect(c2).toMatchObject({ status: "agent", paused_at: null, paused_by: null, handback_reminded_at: null });
    const mine = sent.filter((s) => s.data.conversationId === r.conversationId);
    expect(mine.find((s) => s.name === "agent-turn")?.data).toMatchObject({ messageId: r.messageId, handback: true });
    expect(mine.find((s) => s.name === "notify-handoff")?.data).toMatchObject({ kind: "takeover" });
    const audit = await owner.selectFrom("audit_log").select("action").where("object_id", "=", r.conversationId).orderBy("created_at").execute();
    expect(audit.map((a) => a.action)).toEqual(["handback_reminder", "auto_handback"]);
  });

  it("a teammate's reply after the reminder cancels the take-over and restarts the clock", async () => {
    sent = [];
    const r = await pausedChat("Hello?", 13);
    await runSweep();
    await withTenant(app, { userId: TEAM, businessId: A }, (trx) => beginHumanReply(trx, A, TEAM, r.conversationId, "Sorry, I'm here now."));
    await owner.updateTable("conversations").set({ handback_reminded_at: sql`now() - interval '3 hours'` }).where("id", "=", r.conversationId).execute();
    await runSweep();
    const c = await convo(r.conversationId);
    expect(c.status).toBe("paused_for_human");
    expect(sent.some((s) => s.data.conversationId === r.conversationId && s.name === "agent-turn")).toBe(false);
  });

  it("'Keep it with me' restarts the 12 hours", async () => {
    const r = await pausedChat("Still waiting?", 13);
    await runSweep();
    expect(await withTenant(app, { userId: TEAM, businessId: A }, (trx) => keepChat(trx, r.conversationId))).toBe(true);
    const c = await convo(r.conversationId);
    expect(c.handback_reminded_at).toBeNull();
    expect(Date.now() - new Date(c.paused_at as unknown as string).getTime()).toBeLessThan(60_000);
  });

  it("push subscriptions: each user sees only their own; a job sees only its business's members", async () => {
    const sub = (user: string, i: number) => ({ user_id: user, endpoint: `https://push.example/${user}/${i}`, p256dh: "x".repeat(87), auth: "y".repeat(22) });
    await withUser(app, { userId: TEAM }, (trx) => trx.insertInto("push_subscriptions").values(sub(TEAM, 1)).execute());
    await expect(withUser(app, { userId: TEAM }, (trx) => trx.insertInto("push_subscriptions").values(sub(demoUsers.owner.id, 1)).execute())).rejects.toThrow(/row-level security/);
    const ownerSees = await withUser(app, { userId: demoUsers.owner.id }, (trx) => trx.selectFrom("push_subscriptions").selectAll().where("endpoint", "like", "https://push.example/%").execute());
    expect(ownerSees).toHaveLength(0);
    const job = await withSystem(app, { businessId: A }, (trx) => trx.selectFrom("push_subscriptions").select("user_id").where("endpoint", "like", "https://push.example/%").execute());
    expect(job.map((j) => j.user_id)).toEqual([TEAM]);
    const otherBusiness = await withSystem(app, { businessId: "00000000-0000-4000-8000-0000000000b0" }, (trx) => trx.selectFrom("push_subscriptions").select("user_id").where("endpoint", "like", "https://push.example/%").execute());
    expect(otherBusiness).toHaveLength(0);
    // Signing in as someone else on the same browser moves the endpoint to them.
    await withUser(app, { userId: demoUsers.admin.id }, async (trx) => {
      await sql`select app.claim_push_endpoint(${`https://push.example/${TEAM}/1`})`.execute(trx);
      await trx.insertInto("push_subscriptions").values({ ...sub(demoUsers.admin.id, 0), endpoint: `https://push.example/${TEAM}/1` }).execute();
    });
    const after = await owner.selectFrom("push_subscriptions").select("user_id").where("endpoint", "=", `https://push.example/${TEAM}/1`).execute();
    expect(after.map((a) => a.user_id)).toEqual([demoUsers.admin.id]);
  });
});

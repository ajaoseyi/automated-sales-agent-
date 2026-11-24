/**
 * Team inbox against a real Postgres (TEST_DATABASE_URL, via the SSH tunnel):
 * human replies take the chat over, delivery ticks only move forward,
 * messages stay append-only, the AI checkbox hands back, unread markers are
 * per user.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import {
  beginHumanReply,
  canReplyNow,
  createDb,
  finishHumanReply,
  listInbox,
  loadThread,
  markRead,
  recordInboundMessage,
  recordMessageStatuses,
  setAiReplies,
  withSystem,
  withTenant,
  type Db,
  type Tx,
} from "../src/index";
import { loadEnv } from "../src/env";
import { migrate } from "../src/migrate";
import { DEMO_BUSINESS_ID as A, demoUsers, seedDemo } from "../src/seed/index";

loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const PN = "999000111222";
const OWNER = demoUsers.owner.id;
const TEAM = demoUsers.team.id;

describe("canReplyNow", () => {
  const now = new Date("2026-11-24T12:00:00Z");
  it("allows test chats any time", () => expect(canReplyNow({ channel: "sandbox", lastInboundAt: null }, now)).toBe(true));
  it("allows WhatsApp within 24 h of the customer's last message", () =>
    expect(canReplyNow({ channel: "whatsapp", lastInboundAt: "2026-11-23T12:30:00Z" }, now)).toBe(true));
  it("refuses WhatsApp after 24 h, or when the customer never wrote", () => {
    expect(canReplyNow({ channel: "whatsapp", lastInboundAt: "2026-11-23T11:59:00Z" }, now)).toBe(false);
    expect(canReplyNow({ channel: "whatsapp", lastInboundAt: null }, now)).toBe(false);
  });
});

describe.skipIf(!APP_URL || !OWNER_URL)("team inbox (db)", () => {
  let app: Db;
  let owner: Db;
  const wa = `23480${Date.now().toString().slice(-8)}`;
  let conversationId = "";
  let inboundId = "";

  const asSeed = <T,>(fn: (trx: Tx) => Promise<T>) =>
    owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      return fn(trx);
    });

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 4 }).db;
    await seedDemo(owner);
    await asSeed(async (trx) => {
      await trx.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
      await trx.insertInto("channel_accounts").values({ business_id: A, provider: "whatsapp_cloud", external_id: PN, label: "inbox test" } as never).execute();
    });
    const r = await withSystem(app, { businessId: A }, (trx) =>
      recordInboundMessage(trx, A, { provider: "whatsapp_cloud", channel: "whatsapp", externalAccountId: PN, channelUserId: wa, customerName: "Inbox Tester", text: "Is the black tote available?", channelMessageId: `wamid.inbox.${wa}.1` }),
    );
    conversationId = r!.conversationId;
    inboundId = r!.messageId;
  }, 120_000);

  afterAll(async () => {
    if (conversationId) {
      await asSeed(async (trx) => {
        await trx.deleteFrom("conversations").where("id", "=", conversationId).execute();
        await trx.deleteFrom("customers").where("channel_user_id", "=", wa).execute();
        await trx.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
      });
    }
    await app?.destroy();
    await owner?.destroy();
  });

  it("records the customer's last message time for the 24-hour window", async () => {
    const t = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => loadThread(trx, conversationId));
    expect(t?.lastInboundAt).toBeTruthy();
    expect(t?.windowClosesAt).toBeTruthy();
    expect(canReplyNow(t!)).toBe(true);
  });

  it("shows the chat as unread until the member opens it, per user", async () => {
    const before = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => listInbox(trx, A, TEAM, { search: "Inbox Tester" }));
    expect(before.find((r) => r.id === conversationId)?.unread).toBe(true);
    await withTenant(app, { userId: TEAM, businessId: A }, (trx) => markRead(trx, A, TEAM, conversationId));
    const after = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => listInbox(trx, A, TEAM, { search: "Inbox Tester" }));
    expect(after.find((r) => r.id === conversationId)?.unread).toBe(false);
    const ownerView = await withTenant(app, { userId: OWNER, businessId: A }, (trx) => listInbox(trx, A, OWNER, { search: wa.slice(-6) }));
    expect(ownerView.find((r) => r.id === conversationId)?.unread).toBe(true);
    // Read markers are private to each user.
    const others = await withTenant(app, { userId: OWNER, businessId: A }, (trx) => trx.selectFrom("conversation_reads").selectAll().where("user_id", "=", TEAM).execute());
    expect(others).toHaveLength(0);
  });

  it("a team member's reply takes the chat over and is stored as pending, then sent", async () => {
    const { messageId, tookOver } = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => beginHumanReply(trx, A, TEAM, conversationId, "Yes, we have it."));
    expect(tookOver).toBe(true);
    let t = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => loadThread(trx, conversationId));
    expect(t?.status).toBe("paused_for_human");
    const msg = t!.messages.find((m) => m.id === messageId)!;
    expect(msg).toMatchObject({ sender: "human", status: "pending" });
    expect(msg.senderName).toBeTruthy();

    await withTenant(app, { userId: TEAM, businessId: A }, (trx) => finishHumanReply(trx, messageId, { ok: true, channelMessageId: `wamid.inbox.${wa}.out` }));
    t = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => loadThread(trx, conversationId));
    expect(t!.messages.find((m) => m.id === messageId)?.status).toBe("sent");

    const mine = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => listInbox(trx, A, TEAM, { filter: "mine" }));
    expect(mine.some((r) => r.id === conversationId)).toBe(true);
    const needs = await withTenant(app, { userId: OWNER, businessId: A }, (trx) => listInbox(trx, A, OWNER, { filter: "needs_person" }));
    expect(needs.some((r) => r.id === conversationId)).toBe(true);

    const audit = await withTenant(app, { userId: OWNER, businessId: A }, (trx) =>
      trx.selectFrom("audit_log").select(["action", "actor"]).where("object_id", "=", conversationId).where("action", "=", "human_reply").execute(),
    );
    expect(audit).toEqual([{ action: "human_reply", actor: TEAM }]);
  });

  it("delivery ticks only move forward; a late 'delivered' doesn't undo 'read'", async () => {
    const id = `wamid.inbox.${wa}.out`;
    const apply = (status: "sent" | "delivered" | "read" | "failed") =>
      withSystem(app, { businessId: A }, (trx) => recordMessageStatuses(trx, A, [{ channelMessageId: id, status, error: status === "failed" ? "x" : null }]));
    expect(await apply("read")).toBe(1);
    expect(await apply("delivered")).toBe(0);
    expect(await apply("failed")).toBe(0);
    const row = await withTenant(app, { userId: OWNER, businessId: A }, (trx) => trx.selectFrom("messages").select("status").where("channel_message_id", "=", id).executeTakeFirstOrThrow());
    expect(row.status).toBe("read");
  });

  it("messages are append-only: members can't rewrite what was said", async () => {
    await expect(
      withTenant(app, { userId: OWNER, businessId: A }, (trx) => trx.updateTable("messages").set({ text: "edited" }).where("id", "=", inboundId).execute()),
    ).rejects.toThrow(/append-only/);
  });

  it("ticking 'AI replies' hands the chat back and points at the unanswered customer message", async () => {
    // The customer writes again while a person owns the chat.
    const r = await withSystem(app, { businessId: A }, (trx) =>
      recordInboundMessage(trx, A, { provider: "whatsapp_cloud", channel: "whatsapp", externalAccountId: PN, channelUserId: wa, customerName: null, text: "And the price?", channelMessageId: `wamid.inbox.${wa}.2` }),
    );
    expect(r?.status).toBe("paused_for_human");
    const on = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => setAiReplies(trx, conversationId, true));
    expect(on).toEqual({ changed: true, answerMessageId: r!.messageId });
    const again = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => setAiReplies(trx, conversationId, true));
    expect(again.changed).toBe(false);
    const off = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => setAiReplies(trx, conversationId, false));
    expect(off).toEqual({ changed: true, answerMessageId: null });
    const t = await withTenant(app, { userId: TEAM, businessId: A }, (trx) => loadThread(trx, conversationId));
    expect(t?.status).toBe("paused_for_human");
  });
});

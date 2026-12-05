import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Job } from "pg-boss";
import { createDb, recordHumanEcho, recordInboundMessage, sql, withSystem, type Db } from "@sa/db";
import { loadEnv } from "@sa/db/env";
import { migrate } from "@sa/db/migrate";
import { DEMO_BUSINESS_ID as A, seedDemo } from "@sa/db/seed";
import { parseEchoes } from "@sa/whatsapp";
import { buildAlert, maskNumber, notifyHandoffHandler, toWaId } from "../src/handlers/notify-handoff";

describe("echoes + alert text", () => {
  it("parses smb_message_echoes (teammate replies from the Business app); ignores edits/revokes", () => {
    const body = {
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "smb_message_echoes", value: { metadata: { phone_number_id: "PN1" }, message_echoes: [
        { from: "2348000000000", to: "2348011112222", id: "wamid.1", timestamp: "1767225600", type: "text", text: { body: "I'm here, how can I help?" } },
        { from: "2348000000000", to: "2348011112222", id: "wamid.2", timestamp: "1767225601", type: "revoke", revoke: { original_message_id: "wamid.1" } },
      ] } }] }],
    };
    expect(parseEchoes(body)).toEqual([{ phoneNumberId: "PN1", to: "2348011112222", messageId: "wamid.1", type: "text", text: "I'm here, how can I help?", timestamp: new Date(1767225600 * 1000) }]);
    expect(parseEchoes({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: {} }] }] })).toEqual([]);
  });

  it("formats phone contacts and masks the customer's number", () => {
    expect(toWaId("+234 803 123 4567")).toBe("2348031234567");
    expect(toWaId("0803 123 4567")).toBe("2348031234567");
    expect(maskNumber("2348031234567")).toBe("+234 ••• 4567");
    expect(maskNumber("v_abc")).toBe("a test-chat visitor");
    const a = buildAlert({ businessName: "Kemi's Closet", customerName: "Ada", customerId: "2348031234567", sandbox: false, lastMessage: "I want to talk to a person", reason: "customer asked for a human" });
    expect(a.text).toContain("Ada (+234 ••• 4567)");
    expect(a.text).not.toContain("8031234567");
    expect(a.text).toContain("Reply to them from the inbox on the dashboard.");
  });

  it("links straight to the chat in the inbox, and mentions the phone only for shared numbers", () => {
    const prev = process.env.APP_URL;
    process.env.APP_URL = "https://app.example.ng/";
    try {
      const base = { businessName: "B", customerName: null, customerId: "2348031234567", sandbox: false, lastMessage: null, reason: "r", businessId: "biz-1", conversationId: "conv-1" };
      expect(buildAlert(base).text).toContain("Open the chat: https://app.example.ng/b/biz-1/inbox/conv-1");
      expect(buildAlert(base).text).not.toContain("WhatsApp Business app");
      expect(buildAlert({ ...base, coexistence: true }).text).toContain("or the WhatsApp Business app");
    } finally {
      if (prev === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prev;
    }
  });
});

loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const PN = "TESTPN1";
const job = <T,>(data: T) => ({ id: "t", name: "notify-handoff", data }) as unknown as Job<T>;

describe.skipIf(!APP_URL || !OWNER_URL)("silent handoff (RLS)", () => {
  let app: Db;
  let owner: Db;
  const inbound = (wa: string, text: string, id: string) =>
    withSystem(app, { businessId: A }, (trx) =>
      recordInboundMessage(trx, A, { provider: "whatsapp_cloud", channel: "whatsapp", externalAccountId: PN, channelUserId: wa, customerName: "Ada", text, channelMessageId: id }),
    );

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 2 }).db;
    await seedDemo(owner);
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
      await trx.insertInto("channel_accounts").values({ business_id: A, provider: "whatsapp_cloud", external_id: PN, label: "test" } as never).execute();
    });
  }, 120_000);

  afterAll(async () => {
    await owner?.deleteFrom("channel_accounts").where("external_id", "=", PN).execute();
    await app?.destroy();
    await owner?.destroy();
  });

  it("a teammate replying from the phone takes the chat over (agent goes quiet)", async () => {
    const r = await inbound("2348011112222", "hello", `in-${Date.now()}`);
    expect(r?.status).toBe("agent");
    const echo = await withSystem(app, { businessId: A }, (trx) => recordHumanEcho(trx, A, { externalAccountId: PN, customerWaId: "2348011112222", text: "Hi Ada, it's Kemi", channelMessageId: `echo-${Date.now()}` }));
    expect(echo).toMatchObject({ paused: true });
    const next = await inbound("2348011112222", "thanks!", `in2-${Date.now()}`);
    expect(next?.status).toBe("paused_for_human"); // the agent doesn't answer while a person is on it
  });

  it("a paused chat stays with the person after 12 h (the sweep hands it back), unless it was judged finished", async () => {
    const r = await inbound("2348033334444", "hi", `in3-${Date.now()}`);
    // Simulate an old agent reply (2 days ago), then a silent handoff now.
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.insertInto("messages").values({ business_id: A, conversation_id: r!.conversationId, direction: "outbound", sender: "agent", text: "old", created_at: sql`now() - interval '2 days'` } as never).execute();
      await trx.updateTable("conversations").set({ status: "paused_for_human", paused_at: sql`now()`, escalation_reason: "test" }).where("id", "=", r!.conversationId).execute();
    });
    expect((await inbound("2348033334444", "hello?", `in4-${Date.now()}`))?.status).toBe("paused_for_human");
    await owner.updateTable("conversations").set({ paused_at: sql`now() - interval '13 hours'` }).where("id", "=", r!.conversationId).execute();
    // Quiet for 12 h+: still the person's until the sweep's reminder and take-over.
    expect((await inbound("2348033334444", "anyone?", `in5-${Date.now()}`))?.status).toBe("paused_for_human");
    // The sweep judged the chat finished; the customer comes back with something new: the AI answers at once.
    await owner.updateTable("conversations").set({ handback_ended_at: sql`now() - interval '1 hour'` }).where("id", "=", r!.conversationId).execute();
    expect((await inbound("2348033334444", "new question", `in5b-${Date.now()}`))?.status).toBe("agent");
  });

  it("the alert job notifies (email fallback) and marks the chat notified; a second run does nothing", async () => {
    const r = await inbound("2348055556666", "I want a human", `in6-${Date.now()}`);
    await owner.updateTable("conversations").set({ status: "paused_for_human", paused_at: sql`now()`, escalation_reason: "asked for a human" }).where("id", "=", r!.conversationId).execute();
    const saved = { key: process.env.RESEND_API_KEY, alert: process.env.ALERT_EMAIL_TO };
    process.env.RESEND_API_KEY = ""; // console "email" in tests
    process.env.ALERT_EMAIL_TO = "alerts@example.org";
    const logs: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    try {
      await notifyHandoffHandler(app)([job({ businessId: A, conversationId: r!.conversationId, reason: "asked for a human" })]);
      await notifyHandoffHandler(app)([job({ businessId: A, conversationId: r!.conversationId, reason: "asked for a human" })]);
    } finally {
      console.log = orig;
      process.env.RESEND_API_KEY = saved.key;
      process.env.ALERT_EMAIL_TO = saved.alert;
    }
    expect(logs.filter((l) => l.includes("email to=alerts@example.org"))).toHaveLength(1);
    const c = await owner.selectFrom("conversations").select("handoff_notified_at").where("id", "=", r!.conversationId).executeTakeFirstOrThrow();
    expect(c.handoff_notified_at).not.toBeNull();
  });
});

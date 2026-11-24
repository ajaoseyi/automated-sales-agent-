import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Job } from "pg-boss";
import { advanceInterview, computeCoverage, createDb, draftVersionId, interviewQueue, MAX_FOLLOWUPS, sql, withSystem, withTenant, type Db } from "@sa/db";
import { loadEnv } from "@sa/db/env";
import { migrate } from "@sa/db/migrate";
import { DEMO_BUSINESS_ID as A, demoUsers, seedDemo } from "@sa/db/seed";
import { judgeAnswer, type JudgeInput } from "../src/interview/judge";
import { interviewStepHandler } from "../src/handlers/interview-step";

const base: JudgeInput = {
  businessName: "Carlot",
  situation: "Customer wants money back",
  scenarioQuestion: "What's your refund rule?",
  capture: "time limit, condition, who pays return delivery",
  turns: [
    { role: "interviewer", text: "What's your refund rule?" },
    { role: "owner", text: "we dey exchange within 7 days" },
  ],
  followupsUsed: 0,
};

describe("judgeAnswer", () => {
  it("asks a follow-up while allowed", async () => {
    const v = await judgeAnswer(base, async () => '{"action":"followup","question":"Who pays for return delivery?"}');
    expect(v).toEqual({ action: "followup", question: "Who pays for return delivery?" });
  });

  it("never exceeds the follow-up limit (falls back to the owner's words)", async () => {
    const v = await judgeAnswer({ ...base, followupsUsed: MAX_FOLLOWUPS }, async () => '{"action":"followup","question":"More?"}');
    expect(v).toMatchObject({ action: "rule", rule: "we dey exchange within 7 days", fallback: true });
  });

  it("returns a rule, an internal flag, or a handoff", async () => {
    expect(await judgeAnswer(base, async () => 'Here: {"action":"rule","rule":"Exchange within 7 days.","internal":false}')).toEqual({ action: "rule", rule: "Exchange within 7 days.", internal: false });
    expect(await judgeAnswer(base, async () => '{"action":"rule","rule":"Exchange within 7 days. Never mention refunds.","internal":true}')).toMatchObject({ internal: true });
    expect(await judgeAnswer(base, async () => '{"action":"handoff","rule":""}')).toEqual({ action: "handoff", rule: "Hand these chats to the owner." });
  });

  it("keeps the owner's answer when the rule changes their numbers", async () => {
    expect(await judgeAnswer(base, async () => '{"action":"rule","rule":"Exchange within 14 days.","internal":false}')).toMatchObject({ rule: "we dey exchange within 7 days", fallback: true });
    expect(await judgeAnswer(base, async () => '{"action":"rule","rule":"Exchange within 7 days for a ₦500 fee.","internal":false}')).toMatchObject({ fallback: true });
  });

  it("keeps the owner's answer when the model reply is garbled or there is no model", async () => {
    expect(await judgeAnswer(base, async () => "sorry, I can't")).toMatchObject({ action: "rule", fallback: true });
    expect(await judgeAnswer(base, null)).toMatchObject({ action: "rule", rule: "we dey exchange within 7 days", fallback: true });
  });
});

describe("interview queue + coverage", () => {
  it("asks missing situations first, then ones to confirm; skips supporting ones", () => {
    const sits = [
      { key: "a", is_supporting: false },
      { key: "b", is_supporting: false },
      { key: "c", is_supporting: false },
      { key: "g", is_supporting: true },
    ];
    const cov = computeCoverage(sits, { formKeys: new Set(["a"]), docs: new Map([["b", { docs: [], chats: ["chat.txt"] }]]) });
    expect(interviewQueue(sits, cov)).toEqual(["c", "b"]);
    const after = computeCoverage(sits, { formKeys: new Set(["a"]), interviewKeys: new Set(["b"]), skipped: new Set(["c"]), docs: new Map() });
    expect(Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v.status]))).toEqual({ a: "covered", b: "covered", c: "skipped" });
  });
});

// ---------------------------------------------------------------- against Postgres
loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const fakeJob = <T,>(data: T): Job<T> => ({ id: "t", name: "interview-step", data, retryCount: 0, retryLimit: 0 }) as unknown as Job<T>;
const fakeBoss = { send: async () => "job" } as never;

describe.skipIf(!APP_URL || !OWNER_URL)("interview flow (RLS, no model)", () => {
  let app: Db;
  let owner: Db;
  const admin = demoUsers.admin.id;
  let sessionId = "";

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 2 }).db;
    await seedDemo(owner);
    process.env.ALLOW_REAL_DATA_ON_FREE_TIER = "false"; // force the no-model path: deterministic
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
    await owner?.destroy();
  });

  it("an admin starts an interview; the first question is asked", async () => {
    sessionId = await withTenant(app, { userId: admin, businessId: A }, async (trx) => {
      const versionId = await draftVersionId(trx, A);
      const s = await trx.insertInto("interview_sessions").values({ business_id: A, profile_version_id: versionId, queue: ["refund_request", "late_delivery"], created_by: admin }).returning("id").executeTakeFirstOrThrow();
      await advanceInterview(trx, s.id);
      return s.id;
    });
    const msgs = await owner.selectFrom("interview_messages").select(["role", "situation_key", "text"]).where("session_id", "=", sessionId).execute();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ role: "interviewer", situation_key: "refund_request" });
  });

  it("the worker saves the answer as a draft interview card and asks the next question", async () => {
    const m = await withTenant(app, { userId: admin, businessId: A }, (trx) =>
      trx.insertInto("interview_messages").values({ business_id: A, session_id: sessionId, role: "owner", situation_key: "refund_request", text: "Exchange within 7 days, call me on 0803 123 4567" }).returning("id").executeTakeFirstOrThrow(),
    );
    await interviewStepHandler(app, fakeBoss)([fakeJob({ businessId: A, sessionId, messageId: m.id })]);

    const card = await owner.selectFrom("protocol_cards").select(["source", "status", "rule_summary", "situation_key"]).where("source", "=", "interview").where("business_id", "=", A).executeTakeFirstOrThrow();
    expect(card).toMatchObject({ source: "interview", status: "draft", situation_key: "refund_request" });
    const s = await owner.selectFrom("interview_sessions").select(["current_situation", "queue", "status"]).where("id", "=", sessionId).executeTakeFirstOrThrow();
    expect(s).toEqual({ current_situation: "late_delivery", queue: [], status: "active" });
    const order = await owner.selectFrom("interview_messages").select(["role", "situation_key"]).where("session_id", "=", sessionId).orderBy("created_at").execute();
    expect(order.map((o) => `${o.role}:${o.situation_key}`)).toEqual(["interviewer:refund_request", "owner:refund_request", "interviewer:refund_request", "interviewer:late_delivery"]);
  });

  it("a duplicate job for the same message does nothing", async () => {
    const before = await owner.selectFrom("interview_messages").select((eb) => eb.fn.countAll().as("n")).where("session_id", "=", sessionId).executeTakeFirstOrThrow();
    const anyOwnerMsg = await owner.selectFrom("interview_messages").select("id").where("session_id", "=", sessionId).where("role", "=", "owner").executeTakeFirstOrThrow();
    await interviewStepHandler(app, fakeBoss)([fakeJob({ businessId: A, sessionId, messageId: anyOwnerMsg.id })]);
    const after = await owner.selectFrom("interview_messages").select((eb) => eb.fn.countAll().as("n")).where("session_id", "=", sessionId).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  it("skipping the last situation finishes the interview and records the skip", async () => {
    await withTenant(app, { userId: admin, businessId: A }, (trx) => advanceInterview(trx, sessionId, { skippedKey: "late_delivery" }));
    const s = await owner.selectFrom("interview_sessions").select(["status", "skipped"]).where("id", "=", sessionId).executeTakeFirstOrThrow();
    expect(s).toEqual({ status: "completed", skipped: ["late_delivery"] });
    const v = await owner.selectFrom("profile_versions").select("skipped_situations").where("business_id", "=", A).where("status", "=", "draft").executeTakeFirstOrThrow();
    expect(v.skipped_situations).toEqual(["late_delivery"]);
  });

  it("system jobs can read approved cards and set their embedding, but not edit them; users can't call the embedding function", async () => {
    const card = await withTenant(app, { userId: admin, businessId: A }, async (trx) => {
      const c = await trx.selectFrom("protocol_cards").select("id").where("source", "=", "interview").executeTakeFirstOrThrow();
      await trx.updateTable("protocol_cards").set({ status: "approved" }).where("id", "=", c.id).execute();
      return c.id;
    });
    const vec = `[${Array.from({ length: 768 }, () => 0.01).join(",")}]`;
    await withSystem(app, { businessId: A }, async (trx) => {
      expect(await trx.selectFrom("protocol_cards").select("id").where("id", "=", card).executeTakeFirst()).toBeTruthy();
      const upd = await trx.updateTable("protocol_cards").set({ rule_summary: "hacked" }).where("id", "=", card).executeTakeFirst();
      expect(Number(upd.numUpdatedRows)).toBe(0);
      const r = await sql<{ ok: boolean }>`select app.set_card_embedding(${card}::uuid, ${vec}, 'test:model') as ok`.execute(trx);
      expect(r.rows[0]!.ok).toBe(true);
    });
    const row = await owner.selectFrom("protocol_cards").select(["embedding_model", "rule_summary"]).where("id", "=", card).executeTakeFirstOrThrow();
    expect(row.embedding_model).toBe("test:model");
    expect(row.rule_summary).not.toBe("hacked");
    await expect(withTenant(app, { userId: admin, businessId: A }, (trx) => sql`select app.set_card_embedding(${card}::uuid, ${vec}, 'x')`.execute(trx))).rejects.toThrow(/system jobs only/);
  });
});

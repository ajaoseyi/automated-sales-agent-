/**
 * merge-profile against a real Postgres, as the system actor (RLS applies):
 * draft version creation next to an approved one, document cards rebuilt
 * idempotently, coverage from form answers + documents, and isolation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql, withSystem, type Db, type DocumentExtraction } from "@sa/db";
import { loadEnv } from "@sa/db/env";
import { migrate } from "@sa/db/migrate";
import { DEMO_BUSINESS_ID as A, seedDemo } from "@sa/db/seed";
import { merge, translatePending } from "../src/handlers/merge-profile";

loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const B = "00000000-0000-4000-8000-0000000000b0";
const DOC = "00000000-0000-4000-8000-00000000d0c1";

const extraction: DocumentExtraction = {
  kind: "document",
  situations: [{ key: "refund_request", rule: "Returns within 3 days if unused.", evidence: "returns within 3 days", internal: false }],
  other_rules: [{ title: "Supplier", rule: "Our supplier is in Kano.", evidence: "supplier in Kano", internal: true }],
  faqs: [{ q: "Do you deliver on Sunday?", a: "No." }],
  tone: null,
  stats: { chunks: 1, dropped_unverified: 0, redactions: 0, model_calls: 1, truncated: false },
};

describe.skipIf(!APP_URL || !OWNER_URL)("merge-profile (system actor, RLS)", () => {
  let app: Db;
  let owner: Db;

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 2 }).db;
    await seedDemo(owner);
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      // An approved v1 the system actor can't see: the new draft must become v2.
      const v1 = await trx.insertInto("profile_versions").values({ business_id: A, version: 1, status: "approved" }).returning("id").executeTakeFirstOrThrow();
      await trx.insertInto("protocol_cards").values({ business_id: A, profile_version_id: v1.id, situation_key: "payment_methods", title: "Pay", owner_words: "x", rule_summary: "x", source: "form", status: "approved" }).execute();
      await trx.insertInto("documents").values({
        id: DOC, business_id: A, storage_path: `${A}/${DOC}`, original_name: "returns.pdf", type: "pdf", mime_type: "application/pdf", size_bytes: 10,
        extraction_status: "done", extraction: JSON.stringify(extraction),
      }).execute();
    });
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
    await owner?.destroy();
  });

  it("creates the draft as v2, writes document cards, FAQs and coverage", async () => {
    // Owner answered one situation in the form (lives in the draft version).
    const first = await withSystem(app, { businessId: A }, (trx) => merge(trx, A));
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.insertInto("protocol_cards").values({ business_id: A, profile_version_id: first.versionId, situation_key: "late_delivery", title: "Late", owner_words: "Sorry", rule_summary: "Sorry", source: "form", status: "draft" }).execute();
    });
    const { versionId } = await withSystem(app, { businessId: A }, (trx) => merge(trx, A));
    expect(versionId).toBe(first.versionId);

    const v = await owner.selectFrom("profile_versions").select(["version", "status", "faqs", "coverage"]).where("id", "=", versionId).executeTakeFirstOrThrow();
    expect(v).toMatchObject({ version: 2, status: "draft", faqs: [{ q: "Do you deliver on Sunday?", a: "No." }] });
    const cov = v.coverage as Record<string, { status: string }>;
    expect(cov.refund_request?.status).toBe("covered");
    expect(cov.late_delivery?.status).toBe("covered");
    expect(cov.haggling?.status).toBe("missing");
    expect(cov.greeting).toBeUndefined(); // supporting situations aren't counted

    const cards = await owner.selectFrom("protocol_cards").select(["situation_key", "source", "visibility", "source_ref"]).where("profile_version_id", "=", versionId).orderBy("source").orderBy("situation_key").execute();
    // card_source is an enum, so it sorts in declared order: form, document.
    expect(cards).toEqual([
      { situation_key: "late_delivery", source: "form", visibility: "public", source_ref: null },
      { situation_key: "refund_request", source: "document", visibility: "public", source_ref: DOC },
      { situation_key: null, source: "document", visibility: "internal", source_ref: DOC },
    ]);
  });

  it("translates typed answers once, as the system actor, and again only when reworded", async () => {
    const tx = <T,>(fn: Parameters<typeof withSystem<T>>[2]) => withSystem(app, { businessId: A }, fn);
    let calls = 0;
    const llm = async () => (calls++, JSON.stringify({ rule: "Apologise for the delay.", internal: false, unclear: "Do you offer anything for the delay?" }));
    expect(await translatePending(A, tx, llm)).toBe(1);
    const card = () => owner.selectFrom("protocol_cards").select(["rule_summary", "rule_from", "rule_note", "owner_words"]).where("business_id", "=", A).where("situation_key", "=", "late_delivery").where("source", "=", "form").executeTakeFirstOrThrow();
    expect(await card()).toEqual({ rule_summary: "Apologise for the delay.", rule_from: "Sorry", rule_note: "Do you offer anything for the delay?", owner_words: "Sorry" });

    expect(await translatePending(A, tx, llm)).toBe(0); // nothing changed
    await owner.updateTable("protocol_cards").set({ owner_words: "Sorry o" }).where("business_id", "=", A).where("situation_key", "=", "late_delivery").execute();
    expect(await translatePending(A, tx, llm)).toBe(1);
    expect(calls).toBe(2);
  });

  it("is idempotent, and drops a deleted document's cards on the next merge", async () => {
    const again = await withSystem(app, { businessId: A }, (trx) => merge(trx, A));
    const n = async () => Number((await owner.selectFrom("protocol_cards").select((eb) => eb.fn.countAll().as("n")).where("profile_version_id", "=", again.versionId).where("source", "=", "document").executeTakeFirstOrThrow()).n);
    expect(await n()).toBe(2);
    await owner.deleteFrom("documents").where("id", "=", DOC).execute();
    await withSystem(app, { businessId: A }, (trx) => merge(trx, A));
    expect(await n()).toBe(0);
  });

  it("a merge for business B never touches A's profile", async () => {
    const before = await owner.selectFrom("protocol_cards").select((eb) => eb.fn.countAll().as("n")).where("business_id", "=", A).executeTakeFirstOrThrow();
    await withSystem(app, { businessId: B }, (trx) => merge(trx, B)).catch(() => {});
    const after = await owner.selectFrom("protocol_cards").select((eb) => eb.fn.countAll().as("n")).where("business_id", "=", A).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    // and the version helper refuses to count another business's versions
    const other = await withSystem(app, { businessId: B }, (trx) => sql<{ v: number | null }>`select app.next_profile_version(${A}::uuid) as v`.execute(trx));
    expect(other.rows[0]!.v).toBeNull();
  });
});

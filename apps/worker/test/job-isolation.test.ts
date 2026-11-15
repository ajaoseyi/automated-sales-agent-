/**
 * Proves a background job handler for business A cannot see business B,
 * using the real job wrapper. Requires the RLS suite's fixtures, so it seeds
 * them itself (idempotent).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Job } from "pg-boss";
import { createDb, naira, sql, type Db } from "@sa/db";
import { loadEnv } from "@sa/db/env";
import { migrate } from "@sa/db/migrate";
import { DEMO_BUSINESS_ID as A, seedDemo } from "@sa/db/seed";
import { businessHandler } from "../src/handler";

loadEnv();
const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL;
const B = "00000000-0000-4000-8000-0000000000b0";

const fakeJob = <T>(data: T): Job<T> => ({ id: "test", name: "test-queue", data } as unknown as Job<T>);

describe.skipIf(!APP_URL || !OWNER_URL)("background job isolation", () => {
  let app: Db;
  let owner: Db;

  beforeAll(async () => {
    await migrate(OWNER_URL!, "up", { log: () => {} });
    owner = createDb(OWNER_URL!, { max: 2 }).db;
    app = createDb(APP_URL!, { max: 2 }).db;
    await seedDemo(owner);
    await owner.transaction().execute(async (trx) => {
      await sql`select set_config('app.actor', 'seed', true)`.execute(trx);
      await trx.deleteFrom("businesses").where("id", "=", B).execute();
      await trx.insertInto("businesses").values({ id: B, name: "Business B (job test)" }).execute();
      await trx.insertInto("products").values({ business_id: B, name: "B only", price_kobo: naira(1) }).execute();
    });
  });

  afterAll(async () => {
    await app?.destroy();
    await owner?.destroy();
  });

  it("a job for A sees only A's rows and none of B's", async () => {
    let seen: { business_id: string }[] = [];
    let seenB: unknown[] = [];
    const handler = businessHandler<{ businessId: string }>(app, async ({ tx }) => {
      seen = await tx((trx) => trx.selectFrom("products").select("business_id").execute());
      seenB = await tx((trx) => trx.selectFrom("products").selectAll().where("business_id", "=", B).execute());
    });
    await handler([fakeJob({ businessId: A })]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.business_id === A)).toBe(true);
    expect(seenB).toHaveLength(0);
  });

  it("a job without a businessId is rejected", async () => {
    const handler = businessHandler<{ businessId: string }>(app, async () => {});
    await expect(handler([fakeJob({} as { businessId: string })])).rejects.toThrow(/no businessId/);
  });
});

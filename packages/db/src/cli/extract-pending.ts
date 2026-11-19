/**
 * Queue every document that hasn't been read yet (uploaded before the M3
 * worker existed, or left "pending" while AI reading was switched off).
 * Usage: corepack pnpm db:extract-pending [--all-failed]
 * Runs as the owner (sees all businesses); the worker does the actual reading.
 */
import { PgBoss } from "pg-boss";
import { createDb } from "../client";
import { loadEnv, requireEnv } from "../env";
import { PGBOSS_SCHEMA, QUEUES } from "../jobs";

loadEnv();
const includeFailed = process.argv.includes("--all-failed");
const url = requireEnv("DATABASE_OWNER_URL");
const { db } = createDb(url, { max: 1 });
const boss = new PgBoss({ connectionString: url, schema: PGBOSS_SCHEMA, migrate: false, createSchema: false, supervise: false, schedule: false });

try {
  await boss.start();
  const statuses = includeFailed ? (["pending", "failed"] as const) : (["pending"] as const);
  const docs = await db.selectFrom("documents").select(["id", "business_id", "original_name"]).where("extraction_status", "in", [...statuses]).execute();
  for (const d of docs) {
    if (includeFailed) await db.updateTable("documents").set({ extraction_status: "pending", extraction_error: null }).where("id", "=", d.id).execute();
    await boss.send(QUEUES.extractDocument.name, { businessId: d.business_id, documentId: d.id }, { singletonKey: d.id });
  }
  console.log(`queued ${docs.length} document(s) for reading${docs.length ? ": " + docs.map((d) => d.original_name).join(", ") : ""}`);
  console.log("The worker must be running: corepack pnpm --filter @sa/worker dev");
} finally {
  await boss.stop({ graceful: false });
  await db.destroy();
}

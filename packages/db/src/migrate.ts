import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { PgBoss } from "pg-boss";
import { HANDBACK_SWEEP_CRON, PGBOSS_SCHEMA, QUEUES } from "./jobs";

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/**
 * Run SQL migrations, then install pg-boss and its queues. Must be called with
 * the OWNER connection string — the app role has no DDL rights.
 */
export async function migrate(ownerUrl: string, direction: "up" | "down" = "up", opts: { count?: number; log?: (m: string) => void } = {}) {
  const log = opts.log ?? ((m: string) => console.log(m));
  await runner({
    databaseUrl: ownerUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count: opts.count ?? (direction === "up" ? Infinity : 1),
    migrationsTable: "pgmigrations",
    checkOrder: true,
    log,
    noLock: false,
  });
  if (direction === "up") await installJobQueue(ownerUrl, log);
}

async function installJobQueue(ownerUrl: string, log: (m: string) => void) {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: PGBOSS_SCHEMA,
    migrate: true,
    createSchema: true,
    supervise: false,
    schedule: false,
  });
  boss.on("error", (e) => log(`pg-boss: ${e.message}`));
  await boss.start();
  for (const q of Object.values(QUEUES)) {
    const existing = await boss.getQueue(q.name);
    if (existing) {
      // A queue's policy is fixed at creation; only the other options can change.
      const { policy: _policy, ...options } = q.options as typeof q.options & { policy?: unknown };
      await boss.updateQueue(q.name, options);
    } else await boss.createQueue(q.name, q.options);
  }
  // Recurring jobs (run by whichever worker is up; pg-boss makes sure only one fires per slot).
  await boss.schedule(QUEUES.handbackSweep.name, HANDBACK_SWEEP_CRON);
  await boss.stop({ graceful: false });

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query(`
      grant usage on schema ${PGBOSS_SCHEMA} to app_rw;
      grant select, insert, update, delete on all tables in schema ${PGBOSS_SCHEMA} to app_rw;
      grant usage, select, update on all sequences in schema ${PGBOSS_SCHEMA} to app_rw;
      grant execute on all functions in schema ${PGBOSS_SCHEMA} to app_rw;
      alter default privileges in schema ${PGBOSS_SCHEMA} grant select, insert, update, delete on tables to app_rw;
      alter default privileges in schema ${PGBOSS_SCHEMA} grant usage, select, update on sequences to app_rw;
    `);
  } finally {
    await client.end();
  }
  log(`pg-boss ready (${Object.keys(QUEUES).length} queues)`);
}

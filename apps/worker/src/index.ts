import { PgBoss } from "pg-boss";
import { createDb, PGBOSS_SCHEMA } from "@sa/db";
import { loadEnv, requireEnv } from "@sa/db/env";
import { initTracing, shutdownTracing } from "@sa/llm";
import { buildHandlers } from "./handlers/index";

loadEnv();
initTracing("worker");

async function main() {
  const url = requireEnv("DATABASE_URL"); // app role, never the owner
  const { db } = createDb(url, { max: 5 });
  const boss = new PgBoss({
    connectionString: url,
    schema: PGBOSS_SCHEMA,
    migrate: false, // schema + queues are installed by `pnpm db:migrate` as owner
    createSchema: false,
    max: 4,
  });
  boss.on("error", (e) => console.error("[worker] pg-boss error:", e.message));
  await boss.start();

  const handlers = buildHandlers(db, boss);
  for (const [queue, h] of Object.entries(handlers)) {
    if (typeof h === "function") await boss.work(queue, h);
    else await boss.work(queue, h.options as { includeMetadata: true }, h.handler as never);
  }
  console.log(`[worker] started; handling ${Object.keys(handlers).length} queue(s): ${Object.keys(handlers).join(", ") || "none yet"}`);

  const shutdown = async (sig: string) => {
    console.log(`[worker] ${sig}: stopping`);
    await boss.stop({ graceful: true, timeout: 20_000 });
    await db.destroy();
    await shutdownTracing(); // flush spans still in the batch
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((e) => {
  console.error("[worker] fatal:", e);
  process.exit(1);
});

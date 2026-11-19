import { parseArgs } from "node:util";
import { createDb, sql } from "../client";
import { loadEnv, requireEnv } from "../env";

/**
 * Close a customer's open conversations so their next message starts a fresh
 * one with the agent (dev/admin use). History is kept on the closed rows.
 *
 *   pnpm db:reset-conversation --customer 2348012345678
 *   pnpm db:reset-conversation --all-paused
 */
loadEnv();
const { values: a } = parseArgs({
  options: {
    customer: { type: "string" },
    "all-paused": { type: "boolean", default: false },
  },
});

if (!a.customer && !a["all-paused"]) {
  console.error("Usage: db:reset-conversation --customer <wa_id> | --all-paused");
  process.exit(1);
}

const { db } = createDb(requireEnv("DATABASE_OWNER_URL"), { max: 2 });

async function main() {
  const rows = await db
    .updateTable("conversations")
    .set({ status: "closed" })
    .where("status", "!=", "closed")
    .$if(!!a.customer, (qb) =>
      qb.where("customer_id", "in", db.selectFrom("customers").select("id").where("channel_user_id", "=", a.customer!.replace(/^\+/, ""))),
    )
    .$if(!a.customer, (qb) => qb.where("status", "=", "paused_for_human"))
    .returning(["id", "status", sql<string>`escalation_reason`.as("reason")])
    .execute();
  console.log(rows.length ? `Closed ${rows.length} conversation(s):\n${rows.map((r) => `  ${r.id}  ${r.reason ?? ""}`).join("\n")}` : "No open conversations matched.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());

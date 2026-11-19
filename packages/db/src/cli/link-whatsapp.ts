import { parseArgs } from "node:util";
import { createDb, sql } from "../client";
import { loadEnv, requireEnv } from "../env";

/**
 * Link a WhatsApp Cloud API number to a business (owner role; dev/admin use).
 *
 *   pnpm db:link-whatsapp --business Carlot --phone-number-id 1411288145408304 \
 *     --waba-id 942853398765091 --display "+1 555 172 2601" --mode test
 *
 * --business takes a business id or an exact name. Re-running updates the row,
 * so it can also move a number to another business.
 */
loadEnv();
const { values: a } = parseArgs({
  options: {
    business: { type: "string" },
    "phone-number-id": { type: "string" },
    "waba-id": { type: "string" },
    display: { type: "string" },
    label: { type: "string" },
    mode: { type: "string", default: "test" },
  },
});

if (!a.business || !a["phone-number-id"]) {
  console.error("Usage: db:link-whatsapp --business <id|name> --phone-number-id <id> [--waba-id <id>] [--display <number>] [--label <text>] [--mode test|api_only|coexistence]");
  process.exit(1);
}
if (!["test", "api_only", "coexistence"].includes(a.mode!)) {
  console.error("--mode must be test, api_only or coexistence");
  process.exit(1);
}

const { db } = createDb(requireEnv("DATABASE_OWNER_URL"), { max: 2 });

async function main() {
  const isUuid = /^[0-9a-f-]{36}$/i.test(a.business!);
  const matches = await db
    .selectFrom("businesses")
    .select(["id", "name"])
    .where(isUuid ? "id" : "name", "=", a.business!)
    .execute();
  if (matches.length !== 1) {
    const all = await db.selectFrom("businesses").select(["id", "name"]).orderBy("name").execute();
    throw new Error(
      `${matches.length ? "More than one" : "No"} business matches "${a.business}". Pass an id. Businesses:\n` +
        all.map((b) => `  ${b.id}  ${b.name}`).join("\n"),
    );
  }
  const business = matches[0]!;

  await db
    .insertInto("channel_accounts")
    .values({
      business_id: business.id,
      provider: "whatsapp_cloud",
      external_id: a["phone-number-id"]!,
      waba_id: a["waba-id"] ?? null,
      display_number: a.display ?? null,
      label: a.label ?? null,
      mode: a.mode as "test" | "api_only" | "coexistence",
    })
    .onConflict((oc) =>
      oc.columns(["provider", "external_id"]).doUpdateSet({
        business_id: business.id,
        waba_id: a["waba-id"] ?? null,
        display_number: a.display ?? null,
        label: a.label ?? null,
        mode: a.mode as "test" | "api_only" | "coexistence",
        status: "active",
        updated_at: sql`now()`,
      }),
    )
    .execute();

  console.log(`Linked WhatsApp number ${a.display ?? a["phone-number-id"]} -> ${business.name} (${business.id})`);
  const appUrl = process.env.APP_URL || "http://localhost:3000";
  console.log(`Webhook callback URL: <your public tunnel URL>/api/whatsapp/webhook  (local: ${appUrl}/api/whatsapp/webhook)`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());

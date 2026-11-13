import { migrate } from "../migrate.js";
import { requireEnv } from "../env.js";

const direction = (process.argv[2] ?? "up") as "up" | "down";
if (direction !== "up" && direction !== "down") {
  console.error("usage: migrate [up|down]");
  process.exit(2);
}
// Migrations always run as the OWNER role.
const url = requireEnv(process.env.MIGRATE_TARGET === "test" ? "TEST_DATABASE_OWNER_URL" : "DATABASE_OWNER_URL");

migrate(url, direction)
  .then(() => console.log(`migrate ${direction}: done`))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

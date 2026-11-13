import { createDb } from "../client.js";
import { loadEnv, requireEnv } from "../env.js";
import { seedDemo } from "../seed/index.js";

loadEnv();
const { db } = createDb(requireEnv("DATABASE_OWNER_URL"), { max: 2 });

seedDemo(db, { ownerEmail: process.env.SEED_OWNER_EMAIL })
  .then(({ businessId, sandboxToken }) => {
    const appUrl = process.env.APP_URL ?? "http://localhost:3000";
    console.log(`Seeded demo business ${businessId}`);
    console.log(`Sandbox chat: ${appUrl}/chat/${sandboxToken}`);
    console.log("(The token is shown only once; re-run the seed to get a new link.)");
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());

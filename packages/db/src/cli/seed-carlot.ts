import { createDb } from "../client";
import { loadEnv, requireEnv } from "../env";
import { seedCarlot } from "../seed/index";

loadEnv();
const { db } = createDb(requireEnv("DATABASE_OWNER_URL"), { max: 2 });

// Target: CARLOT_BUSINESS_ID, else the business named "Carlot", else a new one
// owned by CARLOT_OWNER_EMAIL / SEED_OWNER_EMAIL (or a placeholder user).
seedCarlot(db, {
  businessId: process.env.CARLOT_BUSINESS_ID || undefined,
  ownerEmail: process.env.CARLOT_OWNER_EMAIL || process.env.SEED_OWNER_EMAIL || undefined,
})
  .then(({ businessId, created, sandboxToken }) => {
    const appUrl = process.env.APP_URL || "http://localhost:3000";
    console.log(`${created ? "Created" : "Updated"} Carlot ${businessId}`);
    console.log(`Onboarding review: ${appUrl}/b/${businessId}/onboarding/review`);
    console.log(`Sandbox chat: ${appUrl}/chat/${sandboxToken}`);
    console.log("(The token is shown only once; re-run the seed to get a new link.)");
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());

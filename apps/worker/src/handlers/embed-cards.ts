import { sql, type BusinessJob, type Db } from "@sa/db";
import { embed, embeddingModel } from "@sa/llm";
import { businessHandler } from "../handler";

const BATCH = 50;

/**
 * Embed the working profile's cards (the ones the agent uses) that have no
 * vector yet, or one from a different model. Vectors are written through
 * app.set_card_embedding(), which touches only the embedding columns of this
 * business's cards (and also reaches older cards in 'approved' status).
 */
export function embedCardsHandler(db: Db) {
  return businessHandler<BusinessJob>(db, async ({ tx }) => {
    const m = embeddingModel();
    if (!m || process.env.ALLOW_REAL_DATA_ON_FREE_TIER !== "true") {
      console.warn("[embed-cards] no embedding model configured; skipping");
      return;
    }
    const modelId = `${m.provider}:${m.model}`;
    const cards = await tx((trx) =>
      trx
        .selectFrom("protocol_cards")
        .innerJoin("profile_versions", "profile_versions.id", "protocol_cards.profile_version_id")
        .select(["protocol_cards.id", "protocol_cards.title", "protocol_cards.rule_summary"])
        .where("profile_versions.status", "=", "draft")
        .where("protocol_cards.status", "!=", "rejected")
        .where((eb) => eb.or([eb("protocol_cards.embedding", "is", null), eb("protocol_cards.embedding_model", "!=", modelId)]))
        .execute(),
    );
    for (let i = 0; i < cards.length; i += BATCH) {
      const batch = cards.slice(i, i + BATCH);
      const { model, vectors } = await embed(batch.map((c) => `${c.title}: ${c.rule_summary}`));
      await tx(async (trx) => {
        for (const [j, c] of batch.entries()) {
          await sql`select app.set_card_embedding(${c.id}::uuid, ${`[${vectors[j]!.join(",")}]`}, ${model})`.execute(trx);
        }
      });
    }
    if (cards.length) console.log(`[embed-cards] embedded ${cards.length} card(s) with ${modelId}`);
  });
}

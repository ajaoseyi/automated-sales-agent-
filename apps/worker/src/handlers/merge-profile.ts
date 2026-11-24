import type { PgBoss } from "pg-boss";
import { draftVersionId, QUEUES, sql, type BusinessJob, type Db, type DocumentExtraction, type Tx } from "@sa/db";
import { chat, llmAvailable } from "@sa/llm";
import { businessHandler } from "../handler";
import { mergeProfile } from "../extract/merge";
import type { LlmCall } from "../extract/extract";
import { translateAnswer } from "../rules/translate";

/**
 * Rebuild the working profile (the one the agent uses; there is no publish
 * step) from everything known so far:
 *  1. translate the owner's typed answers that changed since they were last
 *     translated into clear rules (model calls outside any transaction);
 *  2. merge every read document's rules, FAQs and tone in one transaction as
 *     the system actor, which RLS limits to DRAFT versions and DRAFT cards;
 *  3. queue embeddings for the cards.
 *
 * Document cards still in draft are replaced wholesale (so a deleted or
 * re-read document drops its old cards); ones the owner removed stay removed.
 */
export function mergeProfileHandler(db: Db, boss?: PgBoss) {
  return businessHandler<BusinessJob>(db, async ({ job, tx }) => {
    const { businessId } = job.data;
    await translatePending(businessId, tx);
    await tx((trx) => merge(trx, businessId));
    await boss?.send(QUEUES.embedCards.name, { businessId }, { singletonKey: businessId, startAfter: 2 });
  });
}

type RunTx = <T>(fn: (trx: Tx) => Promise<T>) => Promise<T>;

/** Translate form answers whose rule wasn't written from their current words. */
export async function translatePending(businessId: string, tx: RunTx, llm: LlmCall | null = defaultLlm(businessId, tx)) {
  if (!llm) return 0; // no model: the agent keeps using the owner's own words
  const work = await tx(async (trx) => {
    const versionId = await draftVersionId(trx, businessId);
    const business = await trx.selectFrom("businesses").select("name").where("id", "=", businessId).executeTakeFirstOrThrow();
    const cards = await trx
      .selectFrom("protocol_cards")
      .innerJoin("situations", "situations.key", "protocol_cards.situation_key")
      .select(["protocol_cards.id", "protocol_cards.owner_words", "situations.situation", "situations.scenario_question", "situations.capture"])
      .where("protocol_cards.profile_version_id", "=", versionId)
      .where("protocol_cards.source", "=", "form")
      .where("protocol_cards.status", "=", "draft")
      .where((eb) => eb.or([eb("protocol_cards.rule_from", "is", null), eb("protocol_cards.rule_from", "!=", eb.ref("protocol_cards.owner_words"))]))
      .execute();
    return { businessName: business.name, cards };
  });
  let done = 0;
  for (const c of work.cards) {
    let t;
    try {
      t = await translateAnswer({ businessName: work.businessName, situation: c.situation, question: c.scenario_question, capture: c.capture, answer: c.owner_words }, llm);
    } catch (e) {
      // Model down: the agent keeps the owner's words for now; the next merge tries again.
      console.warn(`[merge-profile] translation failed, keeping owner's words: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    done++;
    await tx((trx) =>
      trx
        .updateTable("protocol_cards")
        .set({ rule_summary: t.rule, rule_from: c.owner_words, rule_note: t.unclear, visibility: t.internal ? "internal" : "public", embedding: null, embedding_model: null, updated_at: sql`now()` })
        .where("id", "=", c.id)
        // The owner may have reworded it while the model was thinking: leave that for the next run.
        .where("owner_words", "=", c.owner_words)
        .execute(),
    );
  }
  return done;
}

function defaultLlm(businessId: string, tx: RunTx): LlmCall | null {
  if (!llmAvailable("CHAT")) return null;
  return async (messages) => {
    const t0 = Date.now();
    let error: string | null = null;
    try {
      // Room for models that think inline before answering (Gemma 4): a small limit leaves no JSON.
      // The owner is watching the page, so move to the next provider quickly when one is struggling.
      return await chat(messages, { profile: "CHAT", temperature: 0, maxTokens: 3000, timeoutMs: 45_000, retries: 1, traceName: "translate-answer" });
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      throw e;
    } finally {
      await tx((trx) => trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "chat", latency_ms: Date.now() - t0, error }).execute()).catch(() => {});
    }
  };
}

export async function merge(trx: Tx, businessId: string) {
  const versionId = await draftVersionId(trx, businessId);

  const situations = await trx.selectFrom("situations").select(["key", "situation", "is_supporting"]).orderBy("sort_order").execute();
  const own = await trx
    .selectFrom("protocol_cards")
    .select(["situation_key", "source"])
    .where("profile_version_id", "=", versionId)
    .where("source", "in", ["form", "interview"])
    .where("status", "!=", "rejected")
    .where("situation_key", "is not", null)
    .execute();
  const version = await trx.selectFrom("profile_versions").select("skipped_situations").where("id", "=", versionId).executeTakeFirstOrThrow();
  const docs = await trx
    .selectFrom("documents")
    .select(["id", "original_name", "extraction"])
    .where("extraction_status", "=", "done")
    .where("extraction", "is not", null)
    .orderBy("created_at")
    .execute();
  const reviewed = await trx
    .selectFrom("protocol_cards")
    .select(["source_ref", "situation_key", "owner_words"])
    .where("profile_version_id", "=", versionId)
    .where("source", "=", "document")
    .where("status", "!=", "draft")
    .execute();

  const result = mergeProfile({
    situations,
    formKeys: new Set(own.filter((c) => c.source === "form").map((c) => c.situation_key!)),
    interviewKeys: new Set(own.filter((c) => c.source === "interview").map((c) => c.situation_key!)),
    skipped: new Set(version.skipped_situations),
    docs: docs.map((d) => ({ id: d.id, name: d.original_name, extraction: d.extraction as DocumentExtraction })),
    reviewed,
  });

  await trx.deleteFrom("protocol_cards").where("profile_version_id", "=", versionId).where("source", "=", "document").where("status", "=", "draft").execute();
  if (result.cards.length) {
    await trx
      .insertInto("protocol_cards")
      .values(result.cards.map((c) => ({ ...c, business_id: businessId, profile_version_id: versionId, source: "document" as const, status: "draft" as const })))
      .execute();
  }
  await trx
    .updateTable("profile_versions")
    .set({
      coverage: JSON.stringify(result.coverage),
      faqs: JSON.stringify(result.faqs),
      ...(result.tone ? { tone_summary: result.tone.summary, tone_profile: JSON.stringify(result.tone.profile) } : {}),
    })
    .where("id", "=", versionId)
    .execute();
  return { versionId, ...result };
}

import "server-only";
import { computeCoverage, sql, type Coverage, type DocumentExtraction, type Tx } from "@sa/db";

export interface DocCard {
  id: string;
  situation_key: string | null;
  title: string;
  rule_summary: string;
  evidence: string | null;
  visibility: "public" | "internal";
  document: string;
  fromChat: boolean;
}

/**
 * The working profile (what the agent uses; there is no publish step) as the
 * owner sees it during setup: their own answers and how the AI read them, the
 * rules the worker found in their documents, and live coverage. Run inside
 * tenant() (RLS scopes every table to this business).
 */
export async function loadDraftProfile(trx: Tx) {
  const situations = await trx.selectFrom("situations").select(["key", "situation", "scenario_question", "is_supporting"]).orderBy("sort_order").execute();
  const version = await trx.selectFrom("profile_versions").select(["id", "faqs", "tone_summary", "skipped_situations"]).where("status", "=", "draft").executeTakeFirst();
  const cards = version
    ? await trx
        .selectFrom("protocol_cards")
        // source_ref is text (a document id, or "onboarding" for form answers)
        .leftJoin("documents", (j) => j.on(sql<boolean>`documents.id::text = protocol_cards.source_ref`))
        .select([
          "protocol_cards.id",
          "protocol_cards.situation_key",
          "protocol_cards.title",
          "protocol_cards.owner_words",
          "protocol_cards.rule_summary",
          "protocol_cards.rule_from",
          "protocol_cards.rule_note",
          "protocol_cards.evidence",
          "protocol_cards.visibility",
          "protocol_cards.source",
          "documents.original_name",
          "documents.type as doc_type",
        ])
        .where("protocol_cards.profile_version_id", "=", version.id)
        .where("protocol_cards.status", "!=", "rejected")
        .orderBy("protocol_cards.created_at")
        .execute()
    : [];
  const docs = await trx
    .selectFrom("documents")
    .select(["id", "original_name", "type", "size_bytes", "extraction_status", "extraction_error", "extraction"])
    .orderBy("created_at", "desc")
    .execute();

  const answers = new Map<string, string>();
  /** How the AI read each typed answer. pending = not translated from the current words yet. */
  const readings = new Map<string, { rule: string; note: string | null; internal: boolean; pending: boolean }>();
  const interviewKeys = new Set<string>();
  const docCards: DocCard[] = [];
  for (const c of cards) {
    if (c.source === "form" && c.situation_key) {
      answers.set(c.situation_key, c.owner_words);
      readings.set(c.situation_key, { rule: c.rule_summary, note: c.rule_note, internal: c.visibility === "internal", pending: c.rule_from !== c.owner_words });
    }
    else if (c.source === "interview" && c.situation_key) interviewKeys.add(c.situation_key);
    else if (c.source === "document")
      docCards.push({
        id: c.id,
        situation_key: c.situation_key,
        title: c.title,
        rule_summary: c.rule_summary,
        evidence: c.evidence,
        visibility: c.visibility,
        document: c.original_name ?? "a deleted document",
        fromChat: c.doc_type === "whatsapp",
      });
  }

  const bySituation = new Map<string, { docs: string[]; chats: string[] }>();
  for (const c of docCards) {
    if (!c.situation_key) continue;
    const e = bySituation.get(c.situation_key) ?? { docs: [], chats: [] };
    const bucket = c.fromChat ? e.chats : e.docs;
    if (!bucket.includes(c.document)) bucket.push(c.document);
    bySituation.set(c.situation_key, e);
  }
  const coverage: Coverage = computeCoverage(situations, {
    formKeys: new Set(answers.keys()),
    interviewKeys,
    skipped: new Set(version?.skipped_situations ?? []),
    docs: bySituation,
  });

  return {
    versionId: version?.id ?? null,
    situations,
    answers,
    readings,
    docCards,
    coverage,
    faqs: (Array.isArray(version?.faqs) ? version!.faqs : []) as { q: string; a: string }[],
    tone: version?.tone_summary ?? null,
    docs: docs.map((d) => {
      const x = d.extraction as DocumentExtraction | null;
      return {
        id: d.id,
        name: d.original_name,
        type: d.type,
        size: d.size_bytes,
        status: d.extraction_status,
        error: d.extraction_error,
        found: x ? { rules: x.situations.length + x.other_rules.length, faqs: x.faqs.length, tone: !!x.tone, dropped: x.stats.dropped_unverified } : null,
      };
    }),
  };
}

export type DraftProfile = Awaited<ReturnType<typeof loadDraftProfile>>;


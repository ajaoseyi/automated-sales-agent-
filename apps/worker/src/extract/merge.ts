import { computeCoverage, type Coverage, type DocumentExtraction } from "@sa/db";

/**
 * Combine every document's extraction with the owner's own form answers into
 * the draft profile: protocol cards from documents, FAQs, tone, and a coverage
 * map of which situations are still missing. Pure, so it is unit-tested.
 */

export interface MergeSituation {
  key: string;
  situation: string;
  is_supporting: boolean;
}

export interface MergeDoc {
  id: string;
  name: string;
  extraction: DocumentExtraction;
}

export interface CardDraft {
  situation_key: string | null;
  title: string;
  owner_words: string;
  rule_summary: string;
  evidence: string;
  source_ref: string;
  visibility: "public" | "internal";
}

export type { Coverage };

export interface MergeResult {
  cards: CardDraft[];
  faqs: { q: string; a: string }[];
  tone: { summary: string; profile: NonNullable<DocumentExtraction["tone"]> & { source: string } } | null;
  coverage: Coverage;
}

const MAX_FAQS = 40;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function mergeProfile(input: {
  situations: MergeSituation[];
  /** Situation keys the owner answered in the onboarding form. */
  formKeys: Set<string>;
  /** Situation keys answered in the interview, and ones the owner skipped. */
  interviewKeys?: Set<string>;
  skipped?: Set<string>;
  docs: MergeDoc[];
  /** Cards already reviewed (approved/rejected) — don't recreate duplicates of them. */
  reviewed?: { source_ref: string | null; situation_key: string | null; owner_words: string }[];
}): MergeResult {
  const names = new Map(input.situations.map((s) => [s.key, s.situation]));
  // Keyed on the source quote (owner_words), which survives the owner rewording a rule.
  const reviewed = new Set((input.reviewed ?? []).map((r) => `${r.source_ref}|${r.situation_key}|${norm(r.owner_words)}`));
  const seen = new Set<string>();
  const cards: CardDraft[] = [];
  /** situation key -> documents that cover it, split by kind */
  const fromDocs = new Map<string, { docs: string[]; chats: string[] }>();

  for (const d of input.docs) {
    const x = d.extraction;
    const items = [
      ...x.situations.map((r) => ({ ...r, key: r.key as string | null, title: names.get(r.key) ?? r.key })),
      ...x.other_rules.map((r) => ({ key: null as string | null, ...r })),
    ];
    for (const r of items) {
      const dedupe = `${r.key ?? norm(r.title)}|${norm(r.rule)}`;
      if (seen.has(dedupe) || reviewed.has(`${d.id}|${r.key}|${norm(r.evidence)}`)) continue;
      seen.add(dedupe);
      cards.push({
        situation_key: r.key,
        title: r.title,
        owner_words: r.evidence,
        rule_summary: r.rule,
        evidence: `${d.name}: “${r.evidence}”`.slice(0, 500),
        source_ref: d.id,
        visibility: r.internal ? "internal" : "public",
      });
      if (r.key) {
        const e = fromDocs.get(r.key) ?? { docs: [], chats: [] };
        const bucket = x.kind === "chat" ? e.chats : e.docs;
        if (!bucket.includes(d.name)) bucket.push(d.name);
        fromDocs.set(r.key, e);
      }
    }
  }

  const faqs: MergeResult["faqs"] = [];
  for (const d of input.docs) for (const f of d.extraction.faqs) if (faqs.length < MAX_FAQS && !faqs.some((x) => norm(x.q) === norm(f.q))) faqs.push(f);

  // Tone from the most recent chat export that has one.
  const chat = [...input.docs].reverse().find((d) => d.extraction.kind === "chat" && d.extraction.tone);
  const tone = chat?.extraction.tone ? { summary: describeTone(chat.extraction.tone), profile: { ...chat.extraction.tone, source: chat.name } } : null;

  const coverage = computeCoverage(input.situations, { formKeys: input.formKeys, interviewKeys: input.interviewKeys, skipped: input.skipped, docs: fromDocs });
  return { cards, faqs, tone, coverage };
}


function describeTone(t: NonNullable<DocumentExtraction["tone"]>): string {
  const bits = [t.summary.replace(/\.?$/, ".")];
  if (t.languages.length) bits.push(`Languages: ${t.languages.join(", ")}.`);
  if (t.emoji) bits.push(`Emoji: ${t.emoji}.`);
  if (t.greetings.length) bits.push(`Typical greetings: ${t.greetings.map((g) => `“${g}”`).join(", ")}.`);
  return bits.join(" ").slice(0, 600);
}

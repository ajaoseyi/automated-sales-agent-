import "server-only";
import { coverageCounts, sql, type Tx } from "@sa/db";
import { loadDraftProfile } from "./profile";

export const STEPS = [
  { key: "basics", label: "Business basics", short: "Basics" },
  { key: "products", label: "Products & prices", short: "Products" },
  { key: "delivery", label: "Delivery", short: "Delivery" },
  { key: "protocols", label: "Protocols & documents", short: "Protocols" },
  { key: "handoff", label: "Handoff", short: "Handoff" },
  { key: "review", label: "Review", short: "Review" },
] as const;

export type StepKey = (typeof STEPS)[number]["key"];
export const isStep = (s: string): s is StepKey => STEPS.some((x) => x.key === s);
export const nextStep = (s: StepKey): StepKey => STEPS[Math.min(STEPS.findIndex((x) => x.key === s) + 1, STEPS.length - 1)]!.key;
export const prevStep = (s: StepKey): StepKey | null => {
  const i = STEPS.findIndex((x) => x.key === s);
  return i > 0 ? STEPS[i - 1]!.key : null;
};

/** Situation answers needed for the Protocols step to count as done (or 1 document). */
export const MIN_PROTOCOL_ANSWERS = 5;

export interface Progress {
  done: Record<Exclude<StepKey, "review">, boolean>;
  counts: { products: number; zones: number; answers: number; documents: number; contacts: number };
  /** Core situations covered by answers or documents (live), and documents still being read. */
  coverage: ReturnType<typeof coverageCounts> & { reading: number };
  completedAt: Date | null;
  /** Steps required before "Finish onboarding" is allowed. */
  canFinish: boolean;
}

/**
 * Completion is derived from the data itself. Must run inside tenant(): RLS scopes
 * the child tables to this business, but `businesses` is also readable for every
 * business the user belongs to, so that query filters by id explicitly.
 */
export async function getProgress(trx: Tx, businessId: string): Promise<Progress> {
  const b = await trx.selectFrom("businesses").select(["about", "mission", "identity", "onboarding_completed_at"]).where("id", "=", businessId).executeTakeFirstOrThrow();
  const n = async (q: { executeTakeFirstOrThrow(): Promise<{ n: string | number | bigint }> }) => Number((await q.executeTakeFirstOrThrow()).n);
  const counts = {
    products: await n(trx.selectFrom("products").select((eb) => eb.fn.countAll().as("n"))),
    zones: await n(trx.selectFrom("delivery_zones").select((eb) => eb.fn.countAll().as("n"))),
    answers: await n(
      trx.selectFrom("protocol_cards")
        .innerJoin("profile_versions", "profile_versions.id", "protocol_cards.profile_version_id")
        .where("protocol_cards.source", "=", "form")
        .where("profile_versions.status", "=", "draft")
        .select(sql<number>`count(distinct protocol_cards.situation_key)`.as("n")),
    ),
    documents: await n(trx.selectFrom("documents").select((eb) => eb.fn.countAll().as("n"))),
    contacts: await n(trx.selectFrom("escalation_rules").where("escalation_contact", "is not", null).select((eb) => eb.fn.countAll().as("n"))),
  };
  const draft = await loadDraftProfile(trx);
  const coverage = { ...coverageCounts(draft.coverage), reading: draft.docs.filter((d) => d.status === "pending" || d.status === "processing").length };
  const identity = (b.identity ?? {}) as Record<string, unknown>;
  const done = {
    basics: !!(b.about?.trim() && b.mission?.trim() && String(identity.agent_name ?? "").trim()),
    products: counts.products > 0,
    delivery: counts.zones > 0,
    protocols: coverage.covered + coverage.partial >= MIN_PROTOCOL_ANSWERS || counts.documents > 0,
    handoff: counts.contacts > 0,
  };
  return { done, counts, coverage, completedAt: b.onboarding_completed_at, canFinish: done.basics && done.products && done.delivery && done.handoff };
}

/** First step that isn't done yet, or Review when everything required is. */
export const firstOpenStep = (p: Progress): StepKey => STEPS.find((s) => s.key !== "review" && !p.done[s.key])?.key ?? "review";

export const doneCount = (p: Progress) => Object.values(p.done).filter(Boolean).length;
export const TOTAL_REQUIRED = 5;

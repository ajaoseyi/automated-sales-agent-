/**
 * Which core situations the business has told us how to handle. Shared by the
 * worker (stored on the draft profile) and the web app (computed live, so a
 * just-saved answer shows straight away).
 *
 * covered  — the owner answered it in setup, or a document states the rule
 * partial  — only inferred from a WhatsApp chat: the owner should confirm it
 * missing  — nothing yet; the agent hands these chats to a person
 */
export type CoverageStatus = "covered" | "partial" | "missing";
export type Coverage = Record<string, { status: CoverageStatus; reason: string }>;

export interface CoverageSources {
  /** Situation keys answered in the onboarding form. */
  formKeys: Set<string>;
  /** situation key -> names of documents / chat exports with a rule for it. */
  docs: Map<string, { docs: string[]; chats: string[] }>;
}

const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, 2).join(", ")} and ${xs.length - 2} more`);

export function computeCoverage(situations: { key: string; is_supporting: boolean }[], src: CoverageSources): Coverage {
  const out: Coverage = {};
  for (const s of situations) {
    if (s.is_supporting) continue;
    const e = src.docs.get(s.key);
    if (src.formKeys.has(s.key)) out[s.key] = { status: "covered", reason: "Your answer in setup" };
    else if (e?.docs.length) out[s.key] = { status: "covered", reason: `From ${list(e.docs)}` };
    else if (e?.chats.length) out[s.key] = { status: "partial", reason: `Seen in ${list(e.chats)} — confirm it's your rule` };
    else out[s.key] = { status: "missing", reason: "Not in your answers or documents yet" };
  }
  return out;
}

export function coverageCounts(c: Coverage) {
  const v = Object.values(c);
  return { total: v.length, covered: v.filter((x) => x.status === "covered").length, partial: v.filter((x) => x.status === "partial").length, missing: v.filter((x) => x.status === "missing").length };
}

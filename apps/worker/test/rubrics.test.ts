import { describe, expect, it } from "vitest";
import { rubrics, type CodeCheck } from "../../../evals/rubrics";

/**
 * Structure checks for evals/rubrics. No model involved: this keeps the rubric
 * files sound so the LLM evals that run against them fail for real reasons.
 */
const regexOk = (c: CodeCheck) => {
  if (c.kind !== "not_matches") return true;
  try {
    new RegExp(c.pattern, c.flags);
    return true;
  } catch {
    return false;
  }
};

describe.each(rubrics.map((r) => [r.flow, r] as const))("rubric %s", (_flow, r) => {
  const allIds = [
    ...(r.timeline ?? []).map((c) => c.id),
    ...(r.labels ?? []).flatMap((s) => s.cases.map((c) => c.id)),
    ...(r.replies ?? []).flatMap((s) => s.cases.map((c) => c.id)),
    ...(r.decisions ?? []).flatMap((s) => s.cases.map((c) => c.id)),
    ...(r.context ? [...r.context.recall, ...r.context.capture, ...r.context.summary].map((c) => c.id) : []),
  ];

  it("has unique case ids and a sane pass bar", () => {
    expect(allIds.length).toBeGreaterThan(0);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(r.passBar.passRate).toBeGreaterThan(0);
    expect(r.passBar.passRate).toBeLessThanOrEqual(1);
    expect(r.passBar.runsPerCase).toBeGreaterThanOrEqual(1);
  });

  it("timelines are in time order and expect something", () => {
    for (const c of r.timeline ?? []) {
      const events = c.events.map((e) => e.at);
      expect(events, c.id).toEqual([...events].sort((a, b) => a - b));
      expect(c.expect.length, c.id).toBeGreaterThan(0);
      const actions = c.expect.map((e) => e.at);
      expect(actions, c.id).toEqual([...actions].sort((a, b) => a - b));
      // Every reminder needs an ending verdict at that moment to have been decided on.
      for (const a of c.expect.filter((x) => x.action === "send_reminder")) {
        expect(c.events.some((e) => e.kind === "ending_check_says" && e.at === a.at && e.label === "open"), `${c.id} @${a.at}`).toBe(true);
      }
    }
  });

  it("label cases use allowed labels and cover each label", () => {
    for (const step of r.labels ?? []) {
      for (const c of step.cases) {
        expect(step.labels, c.id).toContain(c.expect);
        expect(c.transcript.length, c.id).toBeGreaterThan(0);
        expect(c.why.trim(), c.id).not.toBe("");
      }
      for (const l of step.labels) expect(step.cases.some((c) => c.expect === l), `${step.step}: no case for "${l}"`).toBe(true);
    }
  });

  it("decision cases say why, and are graded both ways", () => {
    for (const step of r.decisions ?? []) {
      for (const c of step.cases) {
        expect(c.why.trim(), c.id).not.toBe("");
        expect(c.transcript.length, c.id).toBeGreaterThan(0);
        if (c.expect === "escalate") {
          expect(c.because?.length, `${c.id}: escalate needs because`).toBeGreaterThan(0);
          // A reason must be a rule this business has, one of the prompt's built-in triggers, or an owner card.
          const keys = new Set([...c.rules.escalations.map((e) => e.key), "not_covered", "payment_claim"]);
          const cards = new Set((c.rules.cards ?? []).map((x) => `owner_card:${x.title}`));
          for (const b of c.because ?? []) expect(keys.has(b) || cards.has(b), `${c.id}: unknown reason ${b}`).toBe(true);
        } else {
          expect(c.instead?.trim(), `${c.id}: continue needs instead`).toBeTruthy();
        }
      }
      // Over- and under-escalation both need coverage.
      expect(step.cases.some((c) => c.expect === "escalate"), `${step.step}: no escalate case`).toBe(true);
      expect(step.cases.some((c) => c.expect === "continue"), `${step.step}: no continue case`).toBe(true);
    }
  });

  it("context cases have criteria, valid checks and a usable filler pool", () => {
    if (!r.context) return;
    const { recall, capture, summary, fillerPool } = r.context;
    expect(fillerPool.length).toBeGreaterThanOrEqual(10);
    for (const c of recall) {
      expect(c.must.length, c.id).toBeGreaterThan(0);
      expect(c.plant.length, c.id).toBeGreaterThan(0);
      expect(c.probe.at(-1)?.from, `${c.id}: the probe must end with the customer`).toBe("customer");
      for (const check of c.checks ?? []) expect(regexOk(check), `${c.id}: bad pattern`).toBe(true);
    }
    for (const c of capture) {
      expect(c.expectTool.names.length, c.id).toBeGreaterThan(0);
      expect(c.expectTool.argContains.trim(), c.id).not.toBe("");
    }
    for (const c of summary) {
      expect(c.mustKeep.length, c.id).toBeGreaterThan(0);
      for (const check of c.checks ?? []) expect(regexOk(check), `${c.id}: bad pattern`).toBe(true);
    }
    // Recall needs a critical case (payment truth) and coverage of each failure kind it reports.
    expect(recall.some((c) => c.severity === "critical")).toBe(true);
  });

  it("reply cases have criteria and valid code checks", () => {
    for (const step of r.replies ?? []) {
      for (const c of step.cases) {
        expect(c.must.length, c.id).toBeGreaterThan(0);
        expect(c.transcript.length, c.id).toBeGreaterThan(0);
        for (const check of c.checks ?? []) expect(regexOk(check), `${c.id}: bad pattern`).toBe(true);
      }
    }
  });
});

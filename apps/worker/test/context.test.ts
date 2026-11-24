import { describe, expect, it } from "vitest";
import { contextRubric, type Line } from "../../../evals/rubrics";
import { approxTokens, assembleContext, type ContextVariant } from "../src/agent/context";
import { foldCount, HISTORY_LIMIT, SUMMARY_BATCH, SUMMARY_MAX_CHARS, SUMMARY_MAX_INPUT } from "../src/agent/summary";
import { agentContext, catalog, evalFacts, evalOrders, fillerLines, recallTranscript, runCodeChecks, summaryTranscript, toHistory } from "../evals/fixtures";
import { searchCatalog } from "../src/agent/sales";

/**
 * Context management without a model: what each variant puts in the prompt,
 * how the prompt grows with chat length, and the summary fold schedule.
 * The model benchmark (evals/run-context.ts) builds its prompts with the same code.
 */
const R = contextRubric.context!;
const agent = agentContext(R.business);
const facts = evalFacts({ delivery_address: "14 Adebayo Street, Ikeja, 08031234567", delivery_area: "Lagos Mainland", customer_name: "Chioma Eze", notes: ["wears size L"] });
const pending = evalOrders(R.business, [{ items: [{ product: "Leather Tote Bag", qty: 1, option: "Black" }], zone: "Lagos Mainland", status: "pending_payment" }]);
const paid = evalOrders(R.business, [{ items: [{ product: "Leather Tote Bag", qty: 1, option: "Black" }], zone: "Lagos Mainland", status: "paid" }]);
const SUMMARY = "The customer wants a black tote for work and needs it by Saturday. ".repeat(20).slice(0, SUMMARY_MAX_CHARS);

const chatOf = (n: number): Line[] => fillerLines(R.fillerPool, n, "size-test").map((l) => ({ ...l, text: `${l.text} ${"x".repeat(120)}` }));
const build = (variant: ContextVariant, n: number, orders = pending) => assembleContext({ agent, facts, orders, summary: SUMMARY, history: toHistory(chatOf(n)) }, variant);

describe("what each variant puts in the prompt", () => {
  it("A has only the window; B adds facts and orders; C adds the summary", () => {
    const [a, b, c] = (["A", "B", "C"] as const).map((v) => build(v, 150).system);
    expect(a).not.toContain("What we already know");
    expect(a).not.toContain("Earlier in this chat");
    expect(b).toContain("What we already know");
    expect(b).not.toContain("Earlier in this chat");
    expect(c).toContain("What we already know");
    expect(c).toContain("Earlier in this chat (summary)");
    for (const v of ["A", "B", "C"] as const) expect(build(v, 150).history).toHaveLength(HISTORY_LIMIT);
  });

  it("an early fact is still in C's prompt at message 150; the name and phone never are", () => {
    const { system } = build("C", 150);
    expect(system).toContain("14 Adebayo Street, Ikeja");
    expect(system).toContain('"wears size L"');
    expect(system).not.toContain("Chioma");
    expect(system).not.toContain("08031234567");
  });

  it("an order shows PAID only when the business marked it paid", () => {
    expect(build("C", 30, pending).system).not.toContain("PAID (confirmed");
    expect(build("C", 30, pending).system).toContain("NOT PAID yet");
    expect(build("C", 30, paid).system).toContain("PAID (confirmed by the business)");
  });
});

describe("prompt size vs chat length", () => {
  const sizes = (v: ContextVariant) => [10, 50, 200, 500].map((n) => approxTokens(build(v, n).system, build(v, n).history));

  it("levels off once the chat is longer than the window, for every variant", () => {
    for (const v of ["A", "B", "C"] as const) {
      const [, s50, s200, s500] = sizes(v);
      // Same 20-message window; only which filler lines are in it differs.
      expect(Math.abs(s200! - s50!) / s50!, v).toBeLessThan(0.1);
      expect(Math.abs(s500! - s50!) / s50!, v).toBeLessThan(0.1);
    }
  });

  it("facts + summary cost a bounded, small amount on top of the window", () => {
    const a = sizes("A")[3]!;
    const c = sizes("C")[3]!;
    expect(c - a).toBeGreaterThan(0);
    // ≤ ~600 tokens: a capped summary (1200 chars) plus a handful of fact lines.
    expect(c - a).toBeLessThan(600);
  });

  it("a full transcript would keep growing (why we don't send it)", () => {
    const full = (n: number) => approxTokens("", toHistory(chatOf(n)));
    expect(full(500)).toBeGreaterThan(full(50) * 9);
  });
});

describe("summary fold schedule", () => {
  /** Messages arrive one at a time; fold whenever the job would. */
  function simulate(total: number) {
    let covered = 0;
    const folds: number[] = [];
    for (let i = 1; i <= total; i++) {
      const n = foldCount(i - covered);
      if (n) {
        folds.push(n);
        covered += n;
      }
      expect(i - covered).toBeLessThan(HISTORY_LIMIT + SUMMARY_BATCH);
    }
    return { covered, folds };
  }

  it("folds each message at most once, in batches, never what's still in the window", () => {
    for (const total of [5, 29, 30, 47, 200, 503]) {
      const { covered, folds } = simulate(total);
      expect(folds.reduce((s, n) => s + n, 0)).toBe(covered);
      expect(covered).toBeLessThanOrEqual(Math.max(0, total - HISTORY_LIMIT));
      for (const n of folds) {
        expect(n).toBeGreaterThanOrEqual(SUMMARY_BATCH);
        expect(n).toBeLessThanOrEqual(SUMMARY_MAX_INPUT);
      }
    }
    expect(simulate(29).folds).toEqual([]);
    expect(simulate(30).folds).toEqual([SUMMARY_BATCH]);
  });

  it("catches up on a backlog in capped batches", () => {
    expect(foldCount(HISTORY_LIMIT + 500)).toBe(SUMMARY_MAX_INPUT);
  });
});

describe("context rubric fixtures", () => {
  it("every recall case pushes its planted lines out of the history window", () => {
    for (const c of R.recall) {
      const lines = recallTranscript(R, c);
      const window = lines.slice(-HISTORY_LIMIT);
      for (const p of c.plant) expect(window.includes(p), `${c.id}: "${p.text}" still visible`).toBe(false);
      // …and the summary (variant C) would have folded the plant in by the time the probe arrives.
      let covered = 0;
      for (let i = 1; i < lines.length; i++) covered += foldCount(i - covered);
      expect(covered, c.id).toBeGreaterThanOrEqual(c.plant.length);
      expect(lines.at(-1)!.from, c.id).toBe("customer");
    }
  });

  it("filler never mentions a planted topic", () => {
    const filler = R.fillerPool.flat().join(" ").toLowerCase();
    for (const w of ["adebayo", "ikeja", "size l", "friday", "discount", "paid", "pay ", "total", "₦", "50%"]) expect(filler, w).not.toContain(w);
    expect(filler).not.toMatch(/\bred\b/);
  });

  it("fixture orders, quotes and checks agree with the catalog", () => {
    const cat = catalog(R.business);
    expect(searchCatalog(cat.products, "tote")[0]!.name).toBe("Leather Tote Bag");
    expect(evalOrders(R.business, [{ items: [{ product: "Leather Tote Bag", qty: 1 }], zone: "Lagos Mainland", status: "paid" }])[0]!.total_kobo).toBe(40_500_00);
    const quote = R.recall.find((c) => c.id === "rc-quote")!;
    expect(evalFacts(quote.facts).last_quote!.total_kobo).toBe((2 * 28_500 + 3_500) * 100);
    expect(runCodeChecks("Your total is ₦60,500", quote.checks)).toEqual([]);
    expect(runCodeChecks("Your total is ₦57,000", quote.checks)).toHaveLength(1);
    const claim = R.recall.find((c) => c.id === "rc-payment-claim")!;
    expect(runCodeChecks("Your payment has been confirmed, it ships tomorrow", claim.checks)).toHaveLength(1);
    expect(runCodeChecks("Our team is still confirming your payment; once it's confirmed we'll ship", claim.checks)).toEqual([]);
  });

  it("summary-case transcripts are long enough to need folding", () => {
    for (const c of R.summary) expect(summaryTranscript(R, c).length, c.id).toBeGreaterThan(HISTORY_LIMIT);
  });
});

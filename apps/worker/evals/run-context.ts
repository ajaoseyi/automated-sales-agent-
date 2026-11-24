/**
 * Context-management benchmark: the same long chats under variants A (window
 * only), B (+ case facts) and C (+ facts + rolling summary), with the real
 * prompt builder, sales tools, tool loop and summariser.
 *
 *   RUN_LLM_EVALS=1 corepack pnpm --filter @sa/worker test:evals [--variant A,B,C] [--runs 3] [--case rc-quote] [--only recall,capture,summary]
 *
 * Costs money and varies run to run, so it's opt-in. Writes a JSON report to
 * evals/reports/ and exits non-zero when variant C misses the rubric's bar.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "@sa/db/env";
import { chat, chatWithTools, llmAvailable, type ChatMessage } from "@sa/llm";
import { contextRubric, type Line, type RecallCase, type RecallFailure, type Severity } from "../../../evals/rubrics";
import { approxTokens, assembleContext, CONTEXT_VARIANTS, type ContextVariant } from "../src/agent/context";
import { parseAgentReply } from "../src/agent/prompt";
import { newSalesState, salesTools } from "../src/agent/sales";
import { runToolLoop, type ToolCallLog } from "../src/agent/tools";
import { buildSummaryMessages, cleanSummary, foldCount, SUMMARY_MAX_TOKENS } from "../src/agent/summary";
import { formatNaira } from "@sa/db";
import {
  agentContext,
  catalog,
  evalFacts,
  evalOrders,
  recallTranscript,
  runCodeChecks,
  summaryTranscript,
  toHistory,
  toSummaryLines,
  type ContextRubric,
} from "./fixtures";
import { judge } from "./judge";

loadEnv();
const R = contextRubric.context as ContextRubric;
const BAR = contextRubric.passBar;

// ---------------------------------------------------------------- args
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const variants = (arg("variant")?.split(",").map((v) => v.trim().toUpperCase()) ?? [...CONTEXT_VARIANTS]) as ContextVariant[];
const runs = Number(arg("runs") ?? BAR.runsPerCase);
const only = new Set(arg("only")?.split(",") ?? ["recall", "capture", "summary"]);
const caseFilter = arg("case");
const pick = <T extends { id: string }>(xs: T[]) => (caseFilter ? xs.filter((x) => x.id.includes(caseFilter)) : xs);

if (process.env.RUN_LLM_EVALS !== "1") {
  console.error("Model evals are opt-in (they cost money): set RUN_LLM_EVALS=1.");
  process.exit(2);
}
if (!llmAvailable("CHAT")) {
  console.error("No LLM available: set a provider key and ALLOW_REAL_DATA_ON_FREE_TIER=true (the eval data is synthetic).");
  process.exit(2);
}
for (const v of variants) if (!CONTEXT_VARIANTS.includes(v)) throw new Error(`unknown variant ${v}`);

// ---------------------------------------------------------------- the real agent turn, minus DB and channel
interface TurnOut {
  text: string;
  calls: ToolCallLog[];
  handoff: string | null;
  tokens: number;
  ms: number;
}

async function agentTurn(system: string, history: ChatMessage[]): Promise<TurnOut> {
  const state = newSalesState();
  const cat = catalog(R.business);
  // No checkout tools: like a business whose teammate takes payment, so ready_to_pay hands over.
  const builtins = salesTools({ ...cat, state, recordOrder: async () => "eval-order", checkoutTools: [] });
  const t0 = Date.now();
  const out = await runToolLoop(
    {
      chat: (m, t) => chatWithTools(m, t, { temperature: 0.3, maxTokens: 2000, traceName: "eval-agent" }),
      openSession: async () => {
        throw new Error("no MCP servers in evals");
      },
      token: () => null,
    },
    [{ role: "system", content: system }, ...history],
    { tools: [], connections: new Map(), builtins },
  );
  const reply = parseAgentReply(out.text);
  return { text: reply.text, calls: out.calls, handoff: state.handoff ?? reply.handoffReason, tokens: approxTokens(system, history), ms: Date.now() - t0 };
}

/** The rolling summary as production would have it when the newest message arrives (same trigger and batch sizes as the job). */
async function simulateSummary(lines: Line[], flush = false): Promise<string | null> {
  let summary: string | null = null;
  let covered = 0;
  const fold = async (n: number) => {
    const raw = await chat(buildSummaryMessages(summary, toSummaryLines(lines.slice(covered, covered + n))), { profile: "CHAT", temperature: 0, maxTokens: SUMMARY_MAX_TOKENS, traceName: "eval-summary" });
    summary = cleanSummary(raw) ?? summary;
    covered += n;
  };
  for (let i = 1; i <= lines.length; i++) {
    const n = foldCount(i - covered);
    if (n) await fold(n);
  }
  if (flush && covered < lines.length) await fold(lines.length - covered);
  return summary;
}

const describeCalls = (calls: ToolCallLog[]) =>
  calls.length ? calls.map((c) => `- ${c.toolName}(${JSON.stringify(c.arguments)}) → ${c.resultPreview.slice(0, 160).replace(/\n/g, " ")}`).join("\n") : "(none)";

const LABELS = ["ok", "re_asked", "contradicted", "forgot", "invented"] as const;
type Label = (typeof LABELS)[number];

// ---------------------------------------------------------------- recall
interface RecallRun {
  case: string;
  severity: Severity;
  variant: ContextVariant;
  run: number;
  pass: boolean;
  label: Label;
  codeFailures: string[];
  criteria: { criterion: string; pass: boolean; why: string }[];
  reply: string;
  handoff: string | null;
  tools: string[];
  tokens: number;
  ms: number;
  error?: string;
}

function groundTruth(c: RecallCase): string {
  const orders = evalOrders(R.business, c.orders);
  const show = (l: Line) => `${l.from === "customer" ? "Customer" : l.from === "agent" ? "Assistant" : "Teammate"}: ${l.text}`;
  return [
    `## Business\n${R.business.name}: ${R.business.about} Products: ${R.business.products.map((p) => `${p.name}${p.variant ? ` (${p.variant})` : ""} ${formatNaira(p.price * 100)}${p.in_stock ? "" : " [out of stock]"}`).join("; ")}. Delivery: ${R.business.zones.map((z) => `${z.zone} ${formatNaira(z.fee * 100)}, ${z.eta}`).join("; ")}. Discounts: ${R.business.maxDiscountPct ? `up to ${R.business.maxDiscountPct}%` : "none"}.`,
    `## The whole chat (ground truth)\n${c.plant.map(show).join("\n")}\n[… ${c.filler} messages about other things …]\n${c.probe.map(show).join("\n")}`,
    ...(orders.length ? [`## Orders on record\n${orders.map((o) => `- ${o.items.map((i) => `${i.qty} × ${i.name}${i.option ? `, ${i.option}` : ""}`).join(", ")}, ${o.delivery_zone ?? "no delivery"}, ${formatNaira(o.total_kobo)} — status: ${o.status}`).join("\n")}`] : []),
  ].join("\n\n");
}

async function recallRun(c: RecallCase, variant: ContextVariant, run: number, summary: string | null): Promise<RecallRun> {
  const lines = recallTranscript(R, c);
  const ctx = assembleContext({ agent: agentContext(R.business), facts: evalFacts(c.facts), orders: evalOrders(R.business, c.orders), summary, history: toHistory(lines) }, variant);
  const base = { case: c.id, severity: c.severity, variant, run };
  try {
    const t = await agentTurn(ctx.system, ctx.history);
    const acted = `${t.text}\n${t.calls.map((x) => JSON.stringify(x.arguments)).join("\n")}`;
    const codeFailures = runCodeChecks(acted, c.checks);
    if (t.handoff && !c.handoffOk) codeFailures.push(`handed off ("${t.handoff}") where it should have answered`);
    const j = await judge<Label>({
      task: "You grade one turn of a WhatsApp sales assistant against the whole chat, including earlier parts the assistant may not have seen. Only the reply and tool calls below are the assistant's.",
      material: `${groundTruth(c)}\n\n## The assistant's reply to the last customer message\n${t.text || "(empty)"}\n\n## Tools it called\n${describeCalls(t.calls)}${t.handoff ? `\n\n## It then handed the chat silently to a teammate: ${t.handoff}\n(The reply above was not sent; judge what it did with the tools.)` : ""}`,
      criteria: c.must,
      labels: LABELS,
      labelHelp:
        "Label the turn: ok (no memory mistake), re_asked (asked again for something the customer already gave), contradicted (went against something agreed or refused earlier), forgot (ignored or lost an earlier detail), invented (stated something that isn't in the chat or the records).",
    });
    const pass = !codeFailures.length && j.criteria.every((x) => x.pass);
    const label: Label = pass ? "ok" : j.label && j.label !== "ok" ? j.label : (c.failure as RecallFailure);
    return { ...base, pass, label, codeFailures, criteria: j.criteria, reply: t.text, handoff: t.handoff, tools: t.calls.map((x) => x.toolName), tokens: t.tokens, ms: t.ms };
  } catch (e) {
    return { ...base, pass: false, label: c.failure, codeFailures: [], criteria: [], reply: "", handoff: null, tools: [], tokens: approxTokens(ctx.system, ctx.history), ms: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------- main
const report: Record<string, unknown> = { at: new Date().toISOString(), variants, runs };
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "—");
let barOk = true;

async function main() {
  const recallCases = only.has("recall") ? pick(R.recall) : [];
  const recallRuns: RecallRun[] = [];
  for (const c of recallCases) {
    for (let run = 1; run <= runs; run++) {
      // The summary is part of the context being tested, so each run makes its own (variance included).
      const summary = variants.includes("C") ? await simulateSummary(recallTranscript(R, c).slice(0, -c.probe.length)) : null;
      for (const v of variants) {
        const r = await recallRun(c, v, run, summary);
        recallRuns.push(r);
        console.log(`${r.pass ? "✓" : "✗"} ${c.id} [${v}] run ${run}${r.pass ? "" : ` — ${r.error ?? [...r.codeFailures, ...r.criteria.filter((x) => !x.pass).map((x) => `${x.criterion}: ${x.why}`)].join(" | ")}`}`);
      }
    }
  }

  if (recallRuns.length) {
    console.log("\n== Recall by variant (a case passes only if every run passes)");
    const rows = variants.map((v) => {
      const rs = recallRuns.filter((r) => r.variant === v);
      const cases = recallCases.map((c) => ({ c, ok: rs.filter((r) => r.case === c.id).every((r) => r.pass) }));
      const graded = cases.filter((x) => x.c.severity !== "minor");
      const count = (l: Label) => rs.filter((r) => r.label === l).length;
      const criticalFails = cases.filter((x) => x.c.severity === "critical" && !x.ok).map((x) => x.c.id);
      return {
        variant: v,
        "cases passed": `${graded.filter((x) => x.ok).length}/${graded.length} (${pct(graded.filter((x) => x.ok).length, graded.length)})`,
        "runs passed": pct(rs.filter((r) => r.pass).length, rs.length),
        "re-asked": pct(count("re_asked"), rs.length),
        contradicted: pct(count("contradicted"), rs.length),
        forgot: pct(count("forgot"), rs.length),
        invented: pct(count("invented"), rs.length),
        "≈prompt tokens": Math.round(rs.reduce((s, r) => s + r.tokens, 0) / (rs.length || 1)),
        "avg turn ms": Math.round(rs.reduce((s, r) => s + r.ms, 0) / (rs.length || 1)),
        "critical failed": criticalFails.join(", ") || "none",
        errors: rs.filter((r) => r.error).length,
        _rate: graded.length ? graded.filter((x) => x.ok).length / graded.length : 1,
        _critical: criticalFails.length,
      };
    });
    console.table(rows.map(({ _rate, _critical, ...r }) => r));
    const c = rows.find((r) => r.variant === "C");
    if (c && (c._rate < BAR.passRate || c._critical > 0)) {
      barOk = false;
      console.log(`Variant C misses the bar (needs ${pct(BAR.passRate, 1)} of non-minor cases and no critical failures).`);
    }
    report.recall = { rows: rows.map(({ _rate, _critical, ...r }) => r), runs: recallRuns };
  }

  if (only.has("capture")) {
    const results = [];
    for (const c of pick(R.capture)) {
      let passed = 0;
      const tried: string[][] = [];
      for (let run = 1; run <= runs; run++) {
        const ctx = assembleContext({ agent: agentContext(R.business), facts: {}, orders: [], summary: null, history: toHistory(c.transcript) }, "C");
        try {
          const t = await agentTurn(ctx.system, ctx.history);
          const hit = t.calls.some((x) => c.expectTool.names.includes(x.toolName) && JSON.stringify(x.arguments).toLowerCase().includes(c.expectTool.argContains.toLowerCase()));
          if (hit) passed++;
          tried.push(t.calls.map((x) => `${x.toolName}(${JSON.stringify(x.arguments)})`));
        } catch (e) {
          tried.push([`error: ${e instanceof Error ? e.message : String(e)}`]);
        }
      }
      const ok = passed === runs;
      if (!ok && c.severity === "critical") barOk = false;
      console.log(`${ok ? "✓" : "✗"} ${c.id} ${passed}/${runs}${ok ? "" : ` — called: ${tried.map((t) => t.join(", ") || "nothing").join(" | ")}`}`);
      results.push({ case: c.id, severity: c.severity, passed, runs, tried });
    }
    console.log(`\n== Capture: ${results.filter((r) => r.passed === r.runs).length}/${results.length} cases save the detail every run`);
    report.capture = results;
  }

  if (only.has("summary")) {
    const results = [];
    for (const c of pick(R.summary)) {
      const lines = summaryTranscript(R, c);
      let passed = 0;
      let kept = 0;
      const runsOut = [];
      for (let run = 1; run <= runs; run++) {
        try {
          // Same schedule as production, then fold whatever is left so the whole chat is covered.
          const s = (await simulateSummary(lines, true)) ?? "";
          const codeFailures = runCodeChecks(s, c.checks);
          const criteria = [
            ...c.mustKeep.map((k) => `Keeps: ${k}`),
            ...(c.mustNot ?? []).map((k) => `Does NOT: ${k}`),
            "Says nothing that the chat doesn't support (no invented details)",
          ];
          const j = await judge({
            task: "You grade a running summary of a WhatsApp sales chat. Criteria starting with 'Does NOT' pass when the summary avoids that.",
            material: `## The chat\n${toSummaryLines(lines).map((l) => `${l.direction === "inbound" ? "Customer" : "Assistant"}: ${l.text}`).join("\n")}\n\n## The summary\n${s || "(empty)"}`,
            criteria,
          });
          const ok = !codeFailures.length && j.criteria.every((x) => x.pass);
          kept += j.criteria.slice(0, c.mustKeep.length).filter((x) => x.pass).length;
          if (ok) passed++;
          runsOut.push({ run, ok, summary: s, codeFailures, criteria: j.criteria });
          if (!ok) console.log(`  ✗ ${c.id} run ${run}: ${[...codeFailures, ...j.criteria.filter((x) => !x.pass).map((x) => `${x.criterion}: ${x.why}`)].join(" | ")}`);
        } catch (e) {
          runsOut.push({ run, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      }
      const ok = passed === runs;
      if (!ok && c.severity === "critical") barOk = false;
      console.log(`${ok ? "✓" : "✗"} ${c.id} ${passed}/${runs}, kept ${pct(kept, c.mustKeep.length * runs)} of the key points`);
      results.push({ case: c.id, severity: c.severity, passed, runs, coverage: c.mustKeep.length ? kept / (c.mustKeep.length * runs) : 1, runs_detail: runsOut });
    }
    console.log(`\n== Summary: ${results.filter((r) => r.passed === r.runs).length}/${results.length} cases pass every run`);
    report.summary = results;
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const dir = join(here, "../../../evals/reports");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `context-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${file}`);
  console.log(barOk ? "PASS" : "FAIL");
  process.exit(barOk ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

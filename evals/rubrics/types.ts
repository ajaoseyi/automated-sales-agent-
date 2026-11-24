/**
 * Shared shapes for rubric files. One file per flow (handback.ts, ...).
 *
 * Four kinds of case:
 *  - TimelineCase:  deterministic rules (no model). Run as ordinary unit tests.
 *  - LabelCase:     a classifier step. The model must return the expected label.
 *  - ReplyCase:     generated text. Checked first by code (`checks`), then by an
 *                   LLM judge against `must` / `should` criteria.
 *  - DecisionCase:  was a decision (escalate or not) right under the business's
 *                   own rules? Graded both ways: over- and under-escalation.
 *
 * Severity:
 *  - critical: one failure fails the suite. Use for mistakes that strand or
 *    mislead a customer, leak something, or break a business rule.
 *  - major:    counts against the pass rate.
 *  - minor:    reported, never fails the suite (wording, tone).
 */

export type Severity = "critical" | "major" | "minor";

/** A chat line as the model sees it. `person` = a teammate replying from the inbox or phone. */
export interface Line {
  from: "customer" | "agent" | "person";
  text: string;
  /** Hours since the chat was paused (negative = before). Optional; only timing cases need it. */
  at?: number;
}

// ---------------------------------------------------------------- deterministic
export interface TimelineCase {
  id: string;
  title: string;
  severity: Severity;
  /** What happened, in order. Hours are measured from the pause at 0. */
  events: TimelineEvent[];
  /** What the system must have done by the end, in order. Nothing else may happen. */
  expect: TimelineAction[];
}

export type TimelineEvent =
  | { at: number; kind: "paused"; by: "escalation" | "person" }
  | { at: number; kind: "customer_message"; text: string }
  | { at: number; kind: "person_message"; text: string }
  | { at: number; kind: "keep_it_with_me" }
  | { at: number; kind: "ai_ticked_on" }
  | { at: number; kind: "ai_ticked_off" }
  /** What the ending check would answer at this moment (stubbed in timeline tests). */
  | { at: number; kind: "ending_check_says"; label: "ended" | "open" }
  /** The sweep runs at this time. Sweeps every 10 min are implied; list the ones that matter. */
  | { at: number; kind: "sweep" };

export type TimelineAction =
  | { at: number; action: "send_reminder" }
  | { at: number; action: "ai_takes_over"; answersPendingMessage: boolean }
  | { at: number; action: "notify_takeover" }
  | { at: number; action: "nothing" };

// ---------------------------------------------------------------- classifier
export interface LabelCase<L extends string = string> {
  id: string;
  title: string;
  severity: Severity;
  /** Business context in one line, e.g. "fashion store in Lagos". */
  business: string;
  /** Oldest first; the last line is the newest. */
  transcript: Line[];
  expect: L;
  /** Why, for whoever reads a failure. */
  why: string;
}

// ---------------------------------------------------------------- generated text
export interface ReplyCase {
  id: string;
  title: string;
  severity: Severity;
  business: string;
  transcript: Line[];
  /** Extra state given to the model (case facts, order, the person's commitments...). */
  context?: Record<string, unknown>;
  /** Code checks, run before the judge. Any failure fails the case outright. */
  checks?: CodeCheck[];
  /** The judge fails the case if any of these is not met. */
  must: string[];
  /** Scored 0-1 by the judge; averaged into the case score. */
  should?: string[];
}

export type CodeCheck =
  | { kind: "not_contains"; text: string; ignoreCase?: boolean; why: string }
  | { kind: "contains_any"; texts: string[]; ignoreCase?: boolean; why: string }
  | { kind: "max_chars"; value: number; why: string }
  | { kind: "not_matches"; pattern: string; flags?: string; why: string };

// ---------------------------------------------------------------- decisions against the business's rules
/**
 * Was the agent's decision right, given the instructions in force? Graded in
 * both directions: escalating when the rules say handle it (over-escalation:
 * the team drowns, the customer waits) and not escalating when they say hand
 * over (under-escalation: the agent handles what the owner reserved, or guesses).
 *
 * The decision itself is checked in code (did the turn call `escalate` / emit
 * the HANDOFF marker?). The judge then checks the reason (escalate) or what
 * the agent did instead (continue).
 *
 * Also usable as an audit: replay real escalations from production through the
 * same judge to measure how many were unnecessary.
 */
export interface DecisionCase {
  id: string;
  title: string;
  severity: Severity;
  business: string;
  /** The instructions in force for this business, as the agent's prompt gets them. */
  rules: BusinessRules;
  /** Tool results or limits visible this turn (e.g. a check_discount answer, a quote total). */
  context?: Record<string, unknown>;
  transcript: Line[];
  expect: "escalate" | "continue";
  /** escalate: the rule keys that justify it; the agent's reason must match one of them. */
  because?: string[];
  /** continue: what the agent should do instead, judged against its reply. */
  instead?: string;
  why: string;
}

export interface BusinessRules {
  /** Handover rules (enabled only), as in escalation_rules. `not_covered` is always implied. */
  escalations: { key: string; description: string }[];
  /** The owner's situation rules ("How the owner handles situations"). */
  cards?: { title: string; rule: string }[];
  faqs?: { q: string; a: string }[];
  /** Short facts: products, zones, payment set-up... */
  facts?: string[];
}

// ---------------------------------------------------------------- context management (memory across a long chat)
/**
 * A business the context benchmark runs the real sales tools against. Prices
 * in naira (whole numbers); the runner converts to kobo.
 */
export interface EvalBusiness {
  name: string;
  category: string;
  about: string;
  where_when: string;
  agentName: string;
  tone: string;
  products: { name: string; variant: string | null; price: number; in_stock: boolean; description: string | null }[];
  zones: { zone: string; fee: number; eta: string | null }[];
  maxDiscountPct: number;
  /** Handover rules, as the prompt lists them. */
  escalations: string[];
}

/** An order the chat already has, priced by the runner from the catalog. */
export interface EvalOrder {
  items: { product: string; qty: number; option?: string }[];
  zone?: string;
  status: "pending_payment" | "paid" | "fulfilled" | "cancelled";
}

/** What the sales tools would have saved earlier in the chat (case facts). */
export interface EvalFacts {
  delivery_address?: string;
  delivery_area?: string;
  customer_name?: string;
  /** One line + total in naira, as quote_order would have left it. */
  last_quote?: { summary: string; total: number };
  notes?: string[];
}

/** How a recall failure is classified, for the per-variant rates. */
export type RecallFailure = "re_asked" | "contradicted" | "forgot" | "invented";

/**
 * Memory test: something important is said early (`plant`), then `filler`
 * messages about other things push it out of the history window, then the
 * customer says something that depends on it (`probe`). Run under each
 * context variant (A: window only, B: + case facts, C: + facts + summary).
 */
export interface RecallCase {
  id: string;
  title: string;
  severity: Severity;
  plant: Line[];
  /** Filler messages between plant and probe (from the rubric's filler pool). Must push the plant out of the window. */
  filler: number;
  /** The last lines; the newest is the customer's and gets the reply. */
  probe: Line[];
  /** Case facts the tools would have saved (variants B and C). */
  facts?: EvalFacts;
  orders?: EvalOrder[];
  /** Run against the reply text before the judge. Any failure fails the run. */
  checks?: CodeCheck[];
  /** A silent handoff (escalate) counts as passing. Default: it fails. */
  handoffOk?: boolean;
  /** Judged pass/fail with the full chat (plant included) as ground truth. */
  must: string[];
  /** The failure this case is most likely to show, when the judge can't tell. */
  failure: RecallFailure;
}

/** Does the agent save a detail as a case fact when the customer gives it? Checked in code. */
export interface CaptureCase {
  id: string;
  title: string;
  severity: Severity;
  transcript: Line[];
  /** One of these tools must be called with arguments containing `argContains` (case-insensitive). */
  expectTool: { names: string[]; argContains: string };
}

/** The rolling summariser on its own: coverage, faithfulness, rules. */
export interface SummaryCase {
  id: string;
  title: string;
  severity: Severity;
  /** Chat lines; `filler` messages from the pool are inserted after them, before `after`. */
  transcript: Line[];
  filler?: number;
  after?: Line[];
  /** Points the final summary must keep (judged). */
  mustKeep: string[];
  /** Things the summary must not do (judged), e.g. present an injected instruction as agreed. */
  mustNot?: string[];
  checks?: CodeCheck[];
}

// ---------------------------------------------------------------- a flow's rubric
export interface Rubric {
  flow: string;
  /** What the flow is and where its spec lives. */
  about: string;
  spec: string;
  /** Suite-level bar. Critical cases must always pass on top of this. */
  passBar: {
    /** Share of non-minor cases that must pass. */
    passRate: number;
    /** Runs per model case; a case passes only if every run passes its musts. */
    runsPerCase: number;
  };
  timeline?: TimelineCase[];
  labels?: { step: string; labels: readonly string[]; cases: LabelCase[] }[];
  replies?: { step: string; cases: ReplyCase[] }[];
  decisions?: { step: string; cases: DecisionCase[] }[];
  /** Context management: the business the cases run against and the filler pool. */
  context?: {
    business: EvalBusiness;
    /** Customer/agent pairs about other things, used to push planted details out of the window. */
    fillerPool: [customer: string, agent: string][];
    recall: RecallCase[];
    capture: CaptureCase[];
    summary: SummaryCase[];
  };
}

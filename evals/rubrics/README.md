# Rubrics

What "good" looks like for each flow that involves a model or a guardrail. The LLM tests (evals) run against these files. Each file is one flow, written as typed TypeScript data so the compiler checks it and tests can import it without a parser.

| File | Flow | Spec |
|---|---|---|
| [handback.ts](handback.ts) | Who controls a chat: the AI checkbox, the 12 h reminder, the 14 h hand-back, the AI's reply when it takes over | [whatsapp-inbox.md](../../docs/milestones/whatsapp-inbox.md#ai-onoff-per-chat-and-automatic-hand-back) |
| [context.ts](context.ts) | What the agent remembers in a long chat: case facts, orders with live status, the rolling summary. Compared across context variants A (window only), B (+ facts), C (+ facts + summary) | [context.ts](../../apps/worker/src/agent/context.ts), [facts.ts](../../apps/worker/src/agent/facts.ts), [summary.ts](../../apps/worker/src/agent/summary.ts) |
| [escalation.ts](escalation.ts) | Was handing over necessary under the business's rules? Over- and under-escalation | [prompt.ts](../../apps/worker/src/agent/prompt.ts) handover rules, `DEFAULT_ESCALATION_RULES` |

Candidates for the next files: `sales-reply` (prices, links and leaks, as `agent/guard.ts` enforces them), `interview-judge` (owner answers → rules), `website-import`.

## Four kinds of case

| Kind | For | How it's checked | Model needed |
|---|---|---|---|
| `timeline` | Deterministic rules (timers, state changes) | Ordinary unit test: replay the events against the real code, with the model's answers stubbed by `ending_check_says` | No |
| `labels` | A classifier step (e.g. *has this chat ended?*) | The model's label must equal `expect` | Yes |
| `replies` | Text the model writes | `checks` run first in code (regex, must or mustn't contain, length). Then an LLM judge marks each `must` (pass/fail) and scores each `should` (0–1) | Yes |
| `decisions` | Was a decision right under the business's own rules (escalate or carry on)? | The decision is read in code (did the turn call `escalate`?). Then the judge checks the reason matches `because` (escalate) or the reply does what `instead` says (continue). Over- and under-escalation are reported separately | Yes |

Decision cases carry the business's `rules` (enabled handover rules, owner situation rules, FAQs, facts), because "necessary" only means something against them. A reason must be one of that business's rules, a built-in trigger (`not_covered`, `payment_claim`), or `owner_card:<title>`. The same judge can audit real escalations from production: replay them and count the unnecessary ones.

### Context cases

| Kind | For | How it's checked |
|---|---|---|
| `recall` | A detail planted early, pushed out of the 20-message window by filler, then needed (`probe`) | Run under A, B and C with the real prompt builder, sales tools and summariser. Code checks run on the reply plus tool arguments, then the judge marks each `must` with the whole chat as ground truth and labels the miss: `re_asked`, `contradicted`, `forgot`, `invented` |
| `capture` | Does the agent save a detail (address, preference, deadline) when the customer gives it? | Code only: one of the expected tools is called with arguments containing the detail |
| `summary` | The summariser on its own | Same fold schedule as production, then a final fold. Code checks (no phone numbers, names, amounts; length), then the judge checks each `mustKeep`, each `mustNot` and faithfulness |

Only variant C (what production runs) is held to the pass bar. A and B show what each layer buys, so a run prints recall, re-ask, contradiction, forgot and invented rates, prompt size and turn time per variant.

## Severity and the pass bar

- **critical**: any failure fails the suite. For mistakes that strand or mislead a customer, leak something, or break a business rule.
- **major**: counts towards the pass rate (`passBar.passRate`, 90% for hand-back).
- **minor**: reported only.

Model cases run `passBar.runsPerCase` times (3 for hand-back). A case passes only if **every** run passes its code checks and musts. A reply that's right 2 times out of 3 is a reply that's wrong for one customer in three.

## Writing cases

- One behaviour per case; the `title` says what it checks, the `why` (labels) says the reason.
- Write transcripts the way customers really write: Nigerian English, Pidgin, Yoruba, Hausa or Igbo phrases, emoji, photos (`[image]`), several short messages in a row.
- Put the case where the cost of an error is clear. Example from hand-back: a wrong *open* costs one reminder, a wrong *ended* leaves a customer waiting, so every case that is open because something is still owed is critical.
- Prefer a code check over a judge criterion whenever the rule can be checked in code (an amount, a phone number, a forbidden word). Judges are for meaning.
- Never put real customer data in a rubric.

## Running

- `corepack pnpm --filter worker test` validates every rubric's structure (unique ids, timelines in order, labels allowed, regexes compile). It needs no model and runs in CI.
- Timeline cases become unit tests as each feature is built (hand-back: the `handback-sweep` job).
- Model evals run as `RUN_LLM_EVALS=1 corepack pnpm --filter @sa/worker test:evals`, against the configured providers (the context data is synthetic, but `ALLOW_REAL_DATA_ON_FREE_TIER=true` is still needed to enable a provider). They're opt-in because they cost money and vary from run to run. Options: `--variant A,B,C`, `--runs 3`, `--case <id or part of it>`, `--only recall,capture,summary`. Each run writes a JSON report to `evals/reports/` (git-ignored) and exits non-zero if variant C misses the bar.
- The runner is [apps/worker/evals/run-context.ts](../../apps/worker/evals/run-context.ts); the judge ([judge.ts](../../apps/worker/evals/judge.ts)) uses the REASONING profile when configured, and is meant to be reused by the other flows' evals.

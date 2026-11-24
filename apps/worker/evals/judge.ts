import { chat, llmAvailable, type ChatMessage } from "@sa/llm";

/**
 * LLM judge for the evals: marks each criterion pass/fail and (optionally)
 * picks one label. Uses the REASONING profile when one is configured.
 * Code checks run before this; the judge is only for meaning.
 */

export interface JudgeResult<L extends string = string> {
  criteria: { criterion: string; pass: boolean; why: string }[];
  label: L | null;
}

const profile = () => (llmAvailable("REASONING") ? "REASONING" : "CHAT") as "REASONING" | "CHAT";

/** First {...} block in the reply, parsed. Models sometimes wrap JSON in prose or fences. */
export function parseJudgeJson(raw: string): unknown {
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error(`judge returned no JSON: ${raw.slice(0, 200)}`);
  return JSON.parse(raw.slice(a, b + 1));
}

export async function judge<L extends string>(opts: {
  /** What is being graded and how strictly. */
  task: string;
  /** The material: chat, reply, tool calls, summary... */
  material: string;
  criteria: string[];
  /** Allowed labels; the judge picks one. Omit for no label. */
  labels?: readonly L[];
  labelHelp?: string;
}): Promise<JudgeResult<L>> {
  const numbered = opts.criteria.map((c, i) => `${i + 1}. ${c}`).join("\n");
  const labelPart = opts.labels?.length ? `,"label":"<one of: ${opts.labels.join(" | ")}>"` : "";
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        opts.task,
        "Judge each criterion strictly and independently: pass only if the material clearly meets it.",
        ...(opts.labelHelp ? [opts.labelHelp] : []),
        `Reply with JSON only: {"criteria":[{"id":1,"pass":true,"why":"<one short sentence>"}]${labelPart}}`,
      ].join("\n"),
    },
    { role: "user", content: `${opts.material}\n\n## Criteria\n${numbered}` },
  ];
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await chat(messages, { profile: profile(), temperature: 0, maxTokens: 1200, traceName: "eval-judge" });
      const json = parseJudgeJson(raw) as { criteria?: { id?: number; pass?: unknown; why?: unknown }[]; label?: unknown };
      const byId = new Map((json.criteria ?? []).map((c, i) => [Number(c.id ?? i + 1), c]));
      const criteria = opts.criteria.map((criterion, i) => {
        const c = byId.get(i + 1);
        if (!c || typeof c.pass !== "boolean") throw new Error(`judge skipped criterion ${i + 1}`);
        return { criterion, pass: c.pass, why: String(c.why ?? "") };
      });
      const label = opts.labels?.includes(json.label as L) ? (json.label as L) : null;
      return { criteria, label };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

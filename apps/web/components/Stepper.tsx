import Link from "next/link";

export interface StepItem {
  key: string;
  label: string;
  short: string;
  href: string;
  status: "done" | "current" | "todo";
  /** Small line under the label: Done, In progress, Optional… */
  sub: string;
}

/** Setup steps as a sidebar; any step can be opened. On phones only the circles show, plus a caption. */
export function Stepper({ steps, agent }: { steps: StepItem[]; agent: string }) {
  const i = steps.findIndex((s) => s.status === "current");
  const current = steps[i];
  return (
    <nav aria-label="Setup steps" className="setup-side">
      <p className="eyebrow">Set up {agent}</p>
      <ol className="steps">
        {steps.map((s, n) => (
          <li key={s.key} className={`step-${s.status}`}>
            <Link href={s.href} aria-current={s.status === "current" ? "step" : undefined} title={s.label}>
              <span className="step-dot" aria-hidden>{s.status === "done" ? "✓" : n + 1}</span>
              <span className="step-text">
                <span className="step-label">{s.label}</span>
                <span className="step-sub">{s.sub}</span>
              </span>
              <span className="sr-only">{s.status === "done" ? " (done)" : s.status === "current" ? " (current)" : ""}</span>
            </Link>
          </li>
        ))}
      </ol>
      {current && <p className="step-caption">Step {i + 1} of {steps.length} · {current.label}</p>}
      <div className="note">
        <strong>Saved as you go</strong>
        <span>Leave any time and pick up where you stopped. Only Protocols is optional.</span>
      </div>
    </nav>
  );
}

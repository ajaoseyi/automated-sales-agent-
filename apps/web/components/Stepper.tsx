import Link from "next/link";

export interface StepItem {
  key: string;
  label: string;
  short: string;
  href: string;
  status: "done" | "current" | "todo";
}

/** Numbered steps; any step can be opened. On phones only the circles show, plus a caption. */
export function Stepper({ steps }: { steps: StepItem[] }) {
  const i = steps.findIndex((s) => s.status === "current");
  const current = steps[i];
  return (
    <nav aria-label="Onboarding steps" className="stepper-wrap">
      <ol className="stepper">
        {steps.map((s, n) => (
          <li key={s.key} className={`step step-${s.status}`}>
            <Link href={s.href} aria-current={s.status === "current" ? "step" : undefined} title={s.label}>
              <span className="step-dot" aria-hidden>{s.status === "done" ? "✓" : n + 1}</span>
              <span className="step-label">{s.short}</span>
              <span className="sr-only">{s.status === "done" ? " (done)" : s.status === "current" ? " (current)" : ""}</span>
            </Link>
          </li>
        ))}
      </ol>
      {current && <p className="step-caption">Step {i + 1} of {steps.length} · {current.label}</p>}
    </nav>
  );
}

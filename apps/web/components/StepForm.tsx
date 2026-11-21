"use client";
import Link from "next/link";
import { useActionState } from "react";
import { ArrowRight } from "./icons";

export interface ActionState { error?: string }

/**
 * Wraps one onboarding step's fields (usually a few cards). Saves through a
 * server action, which redirects to the next step on success or returns { error }.
 * Read-only members get disabled fields and a plain "Next" link.
 */
export function StepForm(props: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  readOnly: boolean;
  backHref?: string | null;
  nextHref: string;
  submitLabel?: string;
  /** Show the submit button but disabled (e.g. Finish before required steps are done). */
  canSubmit?: boolean;
  /** Marigold button: the one "go live" moment. */
  accent?: boolean;
  children: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(props.action, {});
  return (
    <form action={formAction} className="stack-lg">
      <fieldset className="bare" disabled={props.readOnly || pending}>
        <div className="stack-lg">{props.children}</div>
      </fieldset>
      {state.error && <p className="notice danger" role="alert">{state.error}</p>}
      <div className="step-actions">
        {props.backHref ? <Link href={props.backHref} className="button secondary">Back</Link> : <span />}
        {props.readOnly ? (
          <Link href={props.nextHref} className="button">Next<ArrowRight /></Link>
        ) : (
          <button type="submit" className={props.accent ? "accent" : undefined} disabled={pending || props.canSubmit === false}>
            {pending ? "Saving…" : <>{props.submitLabel ?? "Save & continue"}<ArrowRight /></>}
          </button>
        )}
      </div>
    </form>
  );
}

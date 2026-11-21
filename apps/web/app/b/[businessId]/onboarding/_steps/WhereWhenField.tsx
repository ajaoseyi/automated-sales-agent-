"use client";
import { useState, useTransition } from "react";
import { DAY_LABEL, DAYS, friendlyHours, type WhereWhen } from "@/lib/where-when";
import { previewWhereWhen } from "../actions";
import { InfoTip } from "@/components/InfoTip";
import { Pin } from "@/components/icons";

const PERFECT_EXAMPLE =
  "Our shop is at Shop 14, Balogun Market, Lagos Island, and we have a pickup point at 22 Admiralty Way, Lekki Phase 1. We deliver anywhere in Lagos.\n" +
  "Open Monday to Friday 9am–6pm, with a lunch break from 1pm to 2pm. Saturday 10am–4pm. Closed on Sundays.";

const EXAMPLE ="Shop 14, Balogun Market, Lagos Island. We also deliver from our Lekki office.\nOpen Monday to Saturday 9am–6pm, Sundays 1pm–5pm.";

/**
 * One free-text box for locations and opening hours. The owner can check what
 * was understood before saving; saving runs the same extraction on the server.
 */
export function WhereWhenField(props: { businessId: string; initialText: string; initial: WhereWhen; readOnly: boolean; agent: string }) {
  const [text, setText] = useState(props.initialText);
  const [shown, setShown] = useState<{ data: WhereWhen; forText: string; via?: "ai" | "rules" }>({ data: props.initial, forText: props.initialText });
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const stale = text.trim() !== shown.forText.trim();

  const check = () =>
    start(async () => {
      setError(undefined);
      const r = await previewWhereWhen(props.businessId, text);
      if (r.error || !r.result) return setError(r.error ?? "Couldn't read that.");
      const { via, ...data } = r.result;
      setShown({ data, forText: text, via });
    });

  const { locations, hours } = shown.data;
  const empty = !locations.length && !Object.keys(hours).length;

  const initial = props.agent.slice(0, 1).toUpperCase();

  return (
    <>
      <div className="field">
        <div className="label-row">
          <label htmlFor="where_when">Where to find you and when you&apos;re open</label>
          <InfoTip label="See an example">
            <strong>A great answer looks like this:</strong>
            <span className="infotip-example">{PERFECT_EXAMPLE}</span>
            <strong>What helps the agent most</strong>
            <ul>
              <li>A full address for each shop or pickup point, plus any areas you deliver to.</li>
              <li>The days you open, as a range (Monday to Friday) or one by one.</li>
              <li>Times with am/pm, e.g. 9am–6pm, including any lunch break.</li>
              <li>The days you&apos;re closed, so the agent doesn&apos;t guess.</li>
            </ul>
          </InfoTip>
        </div>
        <textarea
          id="where_when"
          name="where_when"
          rows={3}
          maxLength={1500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={EXAMPLE}
          aria-describedby="where_when-hint"
        />
        <p id="where_when-hint" className="hint">Write it the way you&apos;d tell a customer. {props.agent} pulls out the details.</p>
      </div>

      {/* Lets the save reuse what the owner just checked instead of a second (slow) AI call. */}
      {!stale && shown.via && <input type="hidden" name="where_when_checked" value={JSON.stringify({ text: shown.forText, ...shown.data })} />}

      {!props.readOnly && (
        <div className="row" style={{ gap: 14 }}>
          <button type="button" className="secondary small-button" onClick={check} disabled={pending || !text.trim() || !stale}>
            {pending ? "Reading…" : `Check what ${props.agent} understood`}
          </button>
          {error ? <span className="error small" role="alert">{error}</span> : <span className="tiny muted">Takes up to 30 seconds</span>}
        </div>
      )}

      <div className={`sunk understood${stale ? " stale" : ""}`} aria-live="polite">
        <div className="understood-head">
          <span className="agent-mark xs" aria-hidden>{initial}</span>
          <strong>{empty ? "Nothing understood yet" : `Here’s what ${props.agent} understood`}</strong>
          {stale && !empty && <span className="tiny muted">Out of date: check again, or save to update</span>}
          {!stale && shown.via === "rules" && <span className="tiny muted">Read without AI, so double-check it</span>}
        </div>
        {!empty && (
          <div className="grid-2" style={{ gap: 24 }}>
            <div>
              <p className="eyebrow" style={{ marginBottom: 4 }}>Locations</p>
              {locations.length ? (
                <ul className="read-list">{locations.map((l) => <li key={l}><Pin />{l}</li>)}</ul>
              ) : (
                <p className="small muted">None found</p>
              )}
            </div>
            <div>
              <p className="eyebrow" style={{ marginBottom: 4 }}>Opening hours</p>
              <dl className="hours-read">
                {DAYS.map((d) => (
                  <div key={d} className="read-row">
                    <dt>{DAY_LABEL[d]}</dt>
                    <dd className={hours[d] ? undefined : "muted"}>{hours[d] ? friendlyHours(hours[d]) : "Not stated"}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        )}
        {!empty && <p className="hint">Wrong? Edit the text above and check again.</p>}
      </div>
    </>
  );
}

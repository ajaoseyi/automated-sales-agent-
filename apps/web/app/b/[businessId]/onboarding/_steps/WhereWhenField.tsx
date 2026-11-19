"use client";
import { useState, useTransition } from "react";
import { DAY_LABEL, DAYS, friendlyHours, type WhereWhen } from "@/lib/where-when";
import { previewWhereWhen } from "../actions";
import { InfoTip } from "@/components/InfoTip";

const PERFECT_EXAMPLE =
  "Our shop is at Shop 14, Balogun Market, Lagos Island, and we have a pickup point at 22 Admiralty Way, Lekki Phase 1. We deliver anywhere in Lagos.\n" +
  "Open Monday to Friday 9am–6pm, with a lunch break from 1pm to 2pm. Saturday 10am–4pm. Closed on Sundays.";

const EXAMPLE ="Shop 14, Balogun Market, Lagos Island. We also deliver from our Lekki office.\nOpen Monday to Saturday 9am–6pm, Sundays 1pm–5pm.";

/**
 * One free-text box for locations and opening hours. The owner can check what
 * was understood before saving; saving runs the same extraction on the server.
 */
export function WhereWhenField(props: { businessId: string; initialText: string; initial: WhereWhen; readOnly: boolean }) {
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

  return (
    <div className="stack where-when">
      <div>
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
          rows={4}
          maxLength={1500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={EXAMPLE}
          aria-describedby="where_when-hint"
        />
        <p id="where_when-hint" className="hint">
          Write it the way you&apos;d tell a customer: addresses or areas, the days you open and the hours. Your agent will pull out the details.
        </p>
      </div>

      {/* Lets the save reuse what the owner just checked instead of a second (slow) AI call. */}
      {!stale && shown.via && <input type="hidden" name="where_when_checked" value={JSON.stringify({ text: shown.forText, ...shown.data })} />}

      {!props.readOnly && (
        <div className="row">
          <button type="button" className="secondary" onClick={check} disabled={pending || !text.trim() || !stale}>
            {pending ? "Reading…" : "Check what the agent understood"}
          </button>
          {error && <span className="error small" role="alert">{error}</span>}
        </div>
      )}

      <div className={`understood${stale ? " stale" : ""}`} aria-live="polite">
        <p className="label">
          {empty ? "Nothing understood yet" : "Your agent understood"}
          {stale && !empty && <span className="muted small"> — out of date, check again or save to update</span>}
          {!stale && shown.via === "rules" && <span className="muted small"> (read without AI — double-check it)</span>}
        </p>
        {!empty && (
          <div className="grid-2">
            <div>
              <p className="muted small">Locations</p>
              {locations.length ? (
                <ul className="plain">{locations.map((l) => <li key={l}>{l}</li>)}</ul>
              ) : (
                <p className="muted small">None found</p>
              )}
            </div>
            <div>
              <p className="muted small">Opening hours</p>
              <dl className="hours-read">
                {DAYS.map((d) => (
                  <div key={d}>
                    <dt>{DAY_LABEL[d]}</dt>
                    <dd className={hours[d] ? undefined : "muted"}>{hours[d] ? friendlyHours(hours[d]) : "Not stated"}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

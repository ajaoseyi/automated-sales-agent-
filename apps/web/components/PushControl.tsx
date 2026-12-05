"use client";
import { useEffect, useState, useTransition } from "react";
import type { PushLevel } from "@sa/db";
import { getPushLevel, setPushLevel } from "@/lib/push-actions";
import { currentSubscription, disablePush, enablePush, needsInstall, pushSupported, saveSubscription, type PushState } from "@/lib/push-client";

const LEVELS: { key: PushLevel; label: string; hint: string }[] = [
  { key: "handoffs", label: "Only chats that need a person", hint: "Handoffs, and the 12-hour reminders" },
  { key: "mine", label: "+ new messages in my chats", hint: "Chats you've replied in or that are assigned to you" },
  { key: "all", label: "+ every message in chats a person handles", hint: "For whoever watches the inbox" },
];

/**
 * "Alerts on this device": Web Push, so a phone buzzes even with the dashboard
 * closed. Per device; each teammate turns it on on their own phone.
 */
export function PushControl({ vapidKey }: { vapidKey: string | null }) {
  const [state, setState] = useState<PushState | "loading">("loading");
  const [level, setLevel] = useState<PushLevel>("mine");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  useEffect(() => {
    (async () => {
      if (!vapidKey || !pushSupported()) return setState(needsInstall() ? "needs-install" : "unsupported");
      if (Notification.permission === "denied") return setState("denied");
      const sub = await currentSubscription();
      if (!sub || Notification.permission !== "granted") return setState(needsInstall() ? "needs-install" : "off");
      // Known to the server? (It may have been removed, or another person signed in here before.)
      const l = (await getPushLevel(sub.endpoint)) ?? (await saveSubscription(sub)).level ?? null;
      if (l) setLevel(l);
      setState(l ? "on" : "off");
    })().catch(() => setState("off"));
  }, [vapidKey]);

  if (state === "loading" || state === "unsupported") return null;

  const turnOn = () =>
    start(async () => {
      setError(null);
      const r = await enablePush(vapidKey!, level);
      setState(r.state);
      if (r.level) setLevel(r.level);
      if (r.error) setError(r.error);
    });
  const turnOff = () =>
    start(async () => {
      await disablePush();
      setState("off");
    });
  const change = (l: PushLevel) =>
    start(async () => {
      setLevel(l);
      const sub = await currentSubscription();
      const r = sub ? await setPushLevel(sub.endpoint, l) : { error: "Alerts aren't on for this device." };
      if (r.error) setError(r.error);
    });

  return (
    <details className="push-control">
      <summary>
        <span className={`push-dot${state === "on" ? " on" : ""}`} aria-hidden />
        {state === "on" ? "Alerts on for this device" : "Get alerts on this device"}
      </summary>
      <div className="push-body stack-sm">
        {state === "needs-install" && (
          <p className="small">
            On iPhone, add this site to your Home Screen first: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>, and open it from there.
          </p>
        )}
        {state === "denied" && <p className="small">Notifications are blocked for this site. Allow them in your browser&apos;s site settings, then reload.</p>}
        {state === "off" && (
          <>
            <p className="small muted">Your phone or laptop buzzes when a chat needs you, even with this page closed.</p>
            <button type="button" className="small-button" disabled={busy} onClick={turnOn}>Turn on alerts</button>
          </>
        )}
        {state === "on" && (
          <>
            <fieldset className="push-levels">
              <legend className="small">Alert me about</legend>
              {LEVELS.map((l) => (
                <label key={l.key} className="push-level">
                  <input type="radio" name="push-level" value={l.key} checked={level === l.key} disabled={busy} onChange={() => change(l.key)} />
                  <span><span className="small">{l.label}</span><span className="tiny muted">{l.hint}</span></span>
                </label>
              ))}
            </fieldset>
            <button type="button" className="text small-button" disabled={busy} onClick={turnOff}>Turn off on this device</button>
          </>
        )}
        {error && <p className="small notice danger" role="alert">{error}</p>}
      </div>
    </details>
  );
}

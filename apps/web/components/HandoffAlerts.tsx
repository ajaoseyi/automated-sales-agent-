"use client";
import { useEffect, useRef, useState } from "react";
import { Close } from "./icons";
import { enablePush, needsInstall, pushSupported, registerWorker } from "@/lib/push-client";

interface Alert {
  conversationId: string;
  businessId: string;
  businessName: string;
  test: boolean;
  customer: string;
  reason: string;
  lastMessage: string | null;
  at: string;
}

const POLL_MS = 20_000;
const SINCE_KEY = "sa_alerts_since";
const DISMISS_KEY = "sa_alerts_prompt_dismissed";

// Storage can be unavailable (private mode, blocked site data): alerts still work, just without memory.
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

// typeof, not `in`: some embedded browsers expose the name with no working constructor.
const supported = () => typeof window !== "undefined" && typeof window.Notification === "function";

/**
 * Browser alerts for silent handoffs while the dashboard is open in a tab.
 * - After sign-in, asks once for notification permission (browsers require a click to ask).
 * - Polls /api/alerts and shows a system notification per handed-over chat
 *   (tagged by chat, so several open tabs show it once).
 * - Without permission, the same alert shows as a banner on the page.
 */
export function HandoffAlerts({ vapidKey = null }: { vapidKey?: string | null }) {
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [promptHidden, setPromptHidden] = useState(true);
  const [banners, setBanners] = useState<Alert[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void registerWorker(); // ready for push and notification clicks
    if (!supported()) {
      setPermission("unsupported");
      return;
    }
    setPermission(Notification.permission);
    setPromptHidden(store.get(DISMISS_KEY) === "1");
  }, []);

  useEffect(() => {
    let stopped = false;
    // First run: only alerts from now on (or since this browser last checked, if recent).
    if (!store.get(SINCE_KEY)) store.set(SINCE_KEY, new Date().toISOString());

    const show = (a: Alert) => {
      const title = `${a.test ? "[Test] " : ""}${a.businessName}: a customer needs you`;
      const body = `${a.customer} — ${a.reason}.${a.lastMessage ? `\n“${a.lastMessage}”` : ""}\nOpen the inbox to reply.`;
      if (supported() && Notification.permission === "granted") {
        try {
          const n = new Notification(title, { body, tag: `handoff-${a.conversationId}`, requireInteraction: true });
          n.onclick = () => {
            window.focus();
            window.location.href = `/b/${a.businessId}/inbox/${a.conversationId}`;
            n.close();
          };
          return;
        } catch {
          // some mobile browsers only allow notifications from a service worker: fall back to the banner
        }
      }
      setBanners((b) => [a, ...b.filter((x) => x.conversationId !== a.conversationId)].slice(0, 3));
    };

    const poll = async () => {
      try {
        const since = store.get(SINCE_KEY) ?? new Date().toISOString();
        const r = await fetch(`/api/alerts?since=${encodeURIComponent(since)}`, { cache: "no-store" });
        if (r.ok) {
          const j = (await r.json()) as { now: string; alerts: Alert[] };
          // Advance using the server's clock, never the laptop's.
          store.set(SINCE_KEY, j.now);
          j.alerts.forEach(show);
        }
      } catch {
        /* offline: try again next round */
      }
      if (!stopped) timer.current = setTimeout(poll, POLL_MS);
    };
    timer.current = setTimeout(poll, 1500);
    return () => {
      stopped = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const ask = async () => {
    if (!supported()) return;
    // With push configured, one click also subscribes this browser, so alerts
    // arrive even when the dashboard is closed.
    if (vapidKey && pushSupported() && !needsInstall()) {
      const r = await enablePush(vapidKey);
      setPermission(Notification.permission);
      if (r.state === "on") new Notification("Alerts are on", { body: "You'll get an alert here when a chat needs you, even with this page closed.", tag: "alerts-on" });
      return;
    }
    const p = await Notification.requestPermission();
    setPermission(p);
    if (p === "granted") new Notification("Alerts are on", { body: "You'll get an alert here when a chat needs a person.", tag: "alerts-on" });
  };

  return (
    <>
      {permission === "default" && !promptHidden && (
        <div className="alert-prompt" role="region" aria-label="Browser alerts">
          <span>Get an alert in this browser when a customer chat needs you.</span>
          <span className="row">
            <button type="button" className="small-button" onClick={ask}>Allow alerts</button>
            <button type="button" className="text small-button" onClick={() => { store.set(DISMISS_KEY, "1"); setPromptHidden(true); }}>Not now</button>
          </span>
        </div>
      )}
      {banners.length > 0 && (
        <div className="alert-stack" role="alert">
          {banners.map((a) => (
            <div key={a.conversationId} className="alert-banner">
              <span className="alert-icon" aria-hidden>!</span>
              <div>
                <strong>{a.test ? "[Test] " : ""}{a.businessName}: a customer needs you</strong>
                <div className="muted">{a.customer} — {a.reason}.{a.lastMessage ? ` “${a.lastMessage}”` : ""} <a href={`/b/${a.businessId}/inbox/${a.conversationId}`}>Open the chat</a></div>
              </div>
              <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setBanners((b) => b.filter((x) => x.conversationId !== a.conversationId))}><Close /></button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

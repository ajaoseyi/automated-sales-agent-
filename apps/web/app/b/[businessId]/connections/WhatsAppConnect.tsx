"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { WhatsAppConnectResult } from "./whatsapp-actions";

/**
 * "Connect WhatsApp": Meta Embedded Signup in a Facebook popup.
 *
 * Two things come back, in either order:
 *  - FB.login's callback: a one-time `code` (exchanged for a token on the server)
 *  - a postMessage from facebook.com: which WABA and phone number were picked
 * Once the code is in, we wait briefly for the ids and then hand both to the
 * server action, which checks everything with Meta before saving.
 */

type Mode = "coexistence" | "api_only";
interface FinishInput { code: string; wabaId: string | null; phoneNumberId: string | null; mode: Mode; pin: string | null }

interface FacebookSdk {
  init(o: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: { authResponse?: { code?: string } | null }) => void, o: Record<string, unknown>): void;
}
declare global {
  interface Window { FB?: FacebookSdk; fbAsyncInit?: () => void }
}

const SDK_SRC = "https://connect.facebook.net/en_US/sdk.js";
const SESSION_WAIT_MS = 2500;
const isMetaOrigin = (o: string) => /^https:\/\/([a-z0-9-]+\.)?facebook\.com$/.test(o);

export function WhatsAppConnect(props: {
  appId: string;
  configId: string;
  graphVersion: string;
  action: (input: FinishInput) => Promise<WhatsAppConnectResult>;
}) {
  const { appId, configId, graphVersion, action } = props;
  const [ready, setReady] = useState(false);
  // Agent only is the default: coexistence isn't offered in Nigeria and several other countries.
  const [mode, setMode] = useState<Mode>("api_only");
  const [pin, setPin] = useState("");
  const [status, setStatus] = useState<{ kind: "idle" | "waiting" | "error" | "ok"; text?: string }>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  const session = useRef<{ wabaId: string | null; phoneNumberId: string | null } | null>(null);
  const code = useRef<string | null>(null);
  const sent = useRef(false);
  const modeRef = useRef(mode);
  const pinRef = useRef(pin);
  modeRef.current = mode;
  pinRef.current = pin;

  // Load the Facebook SDK once.
  useEffect(() => {
    if (window.FB) {
      setReady(true);
      return;
    }
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: graphVersion });
      setReady(true);
    };
    if (!document.querySelector(`script[src="${SDK_SRC}"]`)) {
      const s = document.createElement("script");
      s.src = SDK_SRC;
      s.async = true;
      s.defer = true;
      s.crossOrigin = "anonymous";
      s.onerror = () => setStatus({ kind: "error", text: "Couldn't load Facebook's signup. Check your connection or ad blocker, then reload." });
      document.body.appendChild(s);
    }
  }, [appId, graphVersion]);

  const submit = useCallback(() => {
    if (sent.current || !code.current) return;
    sent.current = true;
    const input: FinishInput = {
      code: code.current,
      wabaId: session.current?.wabaId ?? null,
      phoneNumberId: session.current?.phoneNumberId ?? null,
      mode: modeRef.current,
      pin: modeRef.current === "api_only" ? pinRef.current : null,
    };
    startTransition(async () => {
      const r = await action(input);
      setStatus(r.ok ? { kind: "ok", text: r.ok } : { kind: "error", text: r.error ?? "Something went wrong." });
    });
  }, [action]);

  // Which account and number the business picked.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isMetaOrigin(event.origin)) return;
      let msg: { type?: string; event?: string; data?: Record<string, string> };
      try {
        msg = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (msg?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (msg.event?.startsWith("FINISH")) {
        session.current = { wabaId: msg.data?.waba_id ?? null, phoneNumberId: msg.data?.phone_number_id ?? null };
        submit();
      } else if (msg.event === "CANCEL") {
        setStatus({ kind: "error", text: msg.data?.current_step ? `Signup was closed at "${msg.data.current_step}". Start again when you're ready.` : "Signup was closed before it finished." });
      } else if (msg.event === "ERROR") {
        setStatus({ kind: "error", text: `Meta reported an error: ${msg.data?.error_message ?? "unknown"}.` });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [submit]);

  const launch = () => {
    if (!window.FB) return;
    if (mode === "api_only" && !/^\d{6}$/.test(pin)) {
      setStatus({ kind: "error", text: "Set a 6-digit PIN first." });
      return;
    }
    session.current = null;
    code.current = null;
    sent.current = false;
    setStatus({ kind: "waiting", text: "Finish the steps in the Facebook window…" });
    window.FB.login(
      (r) => {
        const c = r.authResponse?.code;
        if (!c) {
          setStatus((s) => (s.kind === "error" ? s : { kind: "error", text: "Signup was closed before it finished." }));
          return;
        }
        code.current = c;
        if (session.current) submit();
        else setTimeout(submit, SESSION_WAIT_MS); // the ids message can lag; the server can also look them up
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: {
          // Embedded Signup v4 (Meta serves v4 to every request since v2/v3 were retired on 15 Oct 2026).
          setup: {},
          // Coexistence: the business keeps using the WhatsApp Business app on the same number.
          ...(mode === "coexistence" ? { featureType: "whatsapp_business_app_onboarding" } : {}),
        },
      },
    );
  };

  const busy = pending || status.kind === "waiting";
  return (
    <div className="stack">
      <fieldset className="bare mode-pick" disabled={busy}>
        <legend className="small">How will you use this number?</legend>
        <label className={`mode-option ${mode === "api_only" ? "on" : ""}`}>
          <input type="radio" name="wa-mode" value="api_only" checked={mode === "api_only"} onChange={() => setMode("api_only")} />
          <span>
            <strong>Agent only</strong>
            <span className="small muted">For Nigerian (+234) numbers, and any number you don&apos;t need in the phone app. Chats run through the agent; the WhatsApp Business app stops working for this number.</span>
          </span>
        </label>
        <label className={`mode-option ${mode === "coexistence" ? "on" : ""}`}>
          <input type="radio" name="wa-mode" value="coexistence" checked={mode === "coexistence"} onChange={() => setMode("coexistence")} />
          <span>
            <strong>Keep using the WhatsApp Business app</strong>
            <span className="small muted">Only where Meta offers it (not in Nigeria). Your team keeps chatting from the phone and the agent steps back when someone replies there. You&apos;ll scan a QR code with the app.</span>
          </span>
        </label>
        {mode === "api_only" && (
          <>
            <div className="note">
              <strong>Is this number on the WhatsApp Business app now?</strong>
              <span>
                Back up your chats first, then in the app go to Settings → Account → Delete my account. Wait a few minutes, then connect here.
                Meta won&apos;t verify a number that&apos;s still registered in the app.
              </span>
            </div>
            <div className="field" style={{ maxWidth: 260 }}>
              <label htmlFor="wa-pin">Two-step verification PIN</label>
              <input id="wa-pin" inputMode="numeric" autoComplete="off" maxLength={6} pattern="\d{6}" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6 digits" />
              <p className="hint">If the number already has a PIN, enter that one. Otherwise choose one and keep it safe.</p>
            </div>
          </>
        )}
      </fieldset>
      {status.text && (
        <p className={`notice ${status.kind === "error" ? "danger" : status.kind === "ok" ? "ok" : ""}`} role={status.kind === "error" ? "alert" : "status"}>
          {pending ? "Connecting your number…" : status.text}
        </p>
      )}
      <button type="button" onClick={launch} disabled={!ready || busy} style={{ alignSelf: "flex-start" }}>
        {!ready ? "Loading…" : busy ? "Connecting…" : "Connect with Facebook"}
      </button>
    </div>
  );
}

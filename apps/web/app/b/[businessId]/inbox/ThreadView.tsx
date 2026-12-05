"use client";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { keepChatAction, retryReply, sendReply, setAi } from "./actions";
import { Send } from "@/components/icons";

export interface InboxMsg {
  id: string;
  mine: boolean;
  sender: "agent" | "human" | "customer";
  senderName: string | null;
  text: string | null;
  imageId: string | null;
  status: "pending" | "sent" | "delivered" | "read" | "failed" | null;
  error: string | null;
  at: string;
}

const URL_RE = /(https?:\/\/[^\s]+)/g;
function Linkified({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_RE).map((p, i) => (i % 2 === 1 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

const TICKS: Record<string, { mark: string; label: string }> = {
  pending: { mark: "◷", label: "Sending" },
  sent: { mark: "✓", label: "Sent" },
  delivered: { mark: "✓✓", label: "Delivered" },
  read: { mark: "✓✓", label: "Read" },
};

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short" });

/** "3 h", "40 min" */
function left(untilIso: string | null, now: number) {
  if (!untilIso) return null;
  const ms = Date.parse(untilIso) - now;
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600_000);
  return h >= 1 ? `${h} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
}

export function ThreadView(props: {
  businessId: string;
  conversationId: string;
  aiOn: boolean;
  closed: boolean;
  escalationReason: string | null;
  canReply: boolean;
  windowClosesAt: string | null;
  sandbox: boolean;
  /** Set when the 12-hour reminder went out: the AI takes the chat back at takeoverAt. */
  takeoverAt: string | null;
  messages: InboxMsg[];
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, startSend] = useTransition();
  const [toggling, startToggle] = useTransition();
  const [retrying, startRetry] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);
  const draftKey = `sa_inbox_draft_${props.conversationId}`;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // Keep an unsent draft per chat (this browser only).
  useEffect(() => {
    try {
      setText(sessionStorage.getItem(draftKey) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, [draftKey]);
  useEffect(() => {
    try {
      if (text) sessionStorage.setItem(draftKey, text);
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* storage unavailable */
    }
  }, [text, draftKey]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, props.conversationId]);

  const send = () => {
    const body = text.trim();
    if (!body || sending) return;
    startSend(async () => {
      setError(null);
      const r = await sendReply(props.businessId, props.conversationId, body);
      if (r.error) setError(r.error);
      // A failed WhatsApp send is stored with Retry, so the draft can go either way.
      if (r.ok || r.error?.startsWith("Not sent")) setText("");
      router.refresh();
    });
  };
  const toggle = (on: boolean) =>
    startToggle(async () => {
      setError(null);
      const r = await setAi(props.businessId, props.conversationId, on);
      if (r.error) setError(r.error);
      router.refresh();
    });
  const keep = () =>
    startToggle(async () => {
      setError(null);
      const r = await keepChatAction(props.businessId, props.conversationId);
      if (r.error) setError(r.error);
      router.refresh();
    });
  const retry = (id: string) =>
    startRetry(async () => {
      setError(null);
      const r = await retryReply(props.businessId, id);
      if (r.error) setError(r.error);
      router.refresh();
    });

  const remaining = props.sandbox ? null : left(props.windowClosesAt, now);
  let lastDay = "";

  return (
    <>
      <div className="thread-control">
        <label className="ai-toggle">
          <input type="checkbox" className="toggle" checked={props.aiOn} disabled={toggling || props.closed} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <strong>AI replies in this chat</strong>
            <span className="tiny muted">
              {props.aiOn ? "The AI answers the customer. Replying yourself turns it off." : props.escalationReason ? `Off: ${props.escalationReason}. Tick to hand the chat back.` : "Off: a person is handling this chat. Tick to hand it back."}
            </span>
          </span>
        </label>
      </div>

      {props.takeoverAt && !props.aiOn && (
        <div className="notice warn handback-banner" role="status">
          <span>
            <strong>No reply for 12 hours.</strong> The AI takes this chat back at {time(props.takeoverAt)} unless you reply or keep it.
          </span>
          <span className="row">
            <button type="button" className="small-button" disabled={toggling} onClick={() => toggle(true)}>Turn the AI back on</button>
            <button type="button" className="secondary small-button" disabled={toggling} onClick={keep}>Keep it with me</button>
          </span>
        </div>
      )}

      <ol className="thread inbox-thread" aria-label="Messages" aria-live="polite">
        {props.messages.length === 0 && <li className="small muted">No messages yet.</li>}
        {props.messages.map((m) => {
          const d = day(m.at);
          const divider = d !== lastDay;
          lastDay = d;
          const who = m.sender === "customer" ? "Customer" : m.sender === "agent" ? "AI" : (m.senderName ?? "Teammate");
          const tick = m.status && m.status !== "failed" ? TICKS[m.status] : null;
          return (
            <Fragment key={m.id}>
              {divider && <li className="day-divider tiny muted" aria-hidden>{d}</li>}
              <li className={`bubble ${m.mine ? (m.sender === "agent" ? "ai" : "owner") : "interviewer"}${m.status === "failed" ? " failed" : ""}`}>
                <span className="sr-only">{who}: </span>
                {m.mine && <span className="bubble-meta" aria-hidden>{who}</span>}
                {m.imageId && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="bubble-img" src={`/api/b/${props.businessId}/product-images/${m.imageId}`} alt={m.text?.replace(/^\[photo:?\s*|\]$/g, "") || "Product photo"} loading="lazy" />
                )}
                {m.text && !(m.imageId && /^\[photo/.test(m.text)) && <Linkified text={m.text} />}
                <span className="bubble-foot">
                  <time dateTime={m.at}>{time(m.at)}</time>
                  {tick && <span className={`tick${m.status === "read" ? " read" : ""}`} title={tick.label} aria-label={tick.label}>{tick.mark}</span>}
                </span>
                {m.status === "failed" && (
                  <span className="bubble-error">
                    Not sent{m.error ? `: ${m.error}` : ""}.{" "}
                    {m.sender === "human" && <button type="button" className="link-button" disabled={retrying} onClick={() => retry(m.id)}>Retry</button>}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
      <div ref={endRef} />

      <div className="composer">
        {error && <p className="notice danger" role="alert">{error}</p>}
        {props.closed ? (
          <p className="small muted">This chat is closed.</p>
        ) : !props.canReply ? (
          <p className="notice warn small">
            <span>It&apos;s been more than 24 hours since the customer&apos;s last message. WhatsApp only allows approved template messages now, so you can reply once they write again.</span>
          </p>
        ) : (
          <>
            <label htmlFor="reply" className="sr-only">Reply</label>
            <div className="composer-row">
              <textarea
                id="reply"
                rows={2}
                value={text}
                maxLength={4096}
                placeholder={props.sandbox ? "Reply to the test chat" : "Reply on WhatsApp"}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <button type="button" className="accent composer-send" onClick={send} disabled={sending || !text.trim()} aria-label="Send">
                <Send />
              </button>
            </div>
            <p className="tiny muted">
              {props.aiOn ? "Sending turns the AI off in this chat. " : ""}
              {remaining ? `You can reply for ${remaining} more (WhatsApp's 24-hour window).` : props.sandbox ? "The test chat shows your reply as a teammate's." : ""}
              {" "}Enter sends; Shift+Enter adds a line.
            </p>
          </>
        )}
      </div>
    </>
  );
}

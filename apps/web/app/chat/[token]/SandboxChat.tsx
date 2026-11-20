"use client";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { resetSandbox, sendSandboxMessage } from "./actions";

export interface SandboxMsg {
  id: string;
  mine: boolean;
  human: boolean;
  text: string;
}

const POLL_MS = 2000;
const URL_RE = /(https?:\/\/[^\s]+)/g;

/** Render text with clickable links (payment links). No HTML from the model is ever interpreted. */
function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

export function SandboxChat(props: { token: string; messages: SandboxMsg[]; status: "agent" | "paused_for_human" | "closed"; greeting: string | null }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [refreshing, startRefresh] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);
  const waiting = props.status === "agent" && props.messages.at(-1)?.mine === true;
  const paused = props.status === "paused_for_human";

  // Wait for the reply: refresh again only after the previous refresh landed.
  useEffect(() => {
    if (!(waiting || paused) || refreshing) return;
    const t = setTimeout(() => startRefresh(() => router.refresh()), waiting ? POLL_MS : POLL_MS * 3);
    return () => clearTimeout(t);
  }, [waiting, paused, refreshing, router, props.messages.length]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, waiting]);

  const send = () =>
    start(async () => {
      setError(null);
      const r = await sendSandboxMessage(props.token, text);
      if (r.error) setError(r.error);
      else setText("");
      router.refresh();
    });

  return (
    <div className="stack">
      <ol className="thread wa" aria-label="Chat" aria-live="polite">
        {props.messages.length === 0 && <li className="bubble interviewer muted">{props.greeting || "Send a message to start — ask about a product, a price or delivery."}</li>}
        {props.messages.map((m) => (
          <li key={m.id} className={`bubble ${m.mine ? "owner" : "interviewer"}`}>
            <span className="sr-only">{m.mine ? "You: " : m.human ? "Teammate: " : "Assistant: "}</span>
            {m.human && <span className="small muted">Teammate · </span>}
            <Linkified text={m.text} />
          </li>
        ))}
      </ol>
      {waiting && <p className="typing" role="status">Typing</p>}
      {paused && (
        <p className="notice small" role="status">
          <strong>Test note:</strong> the assistant has quietly handed this chat to your team and alerted them. A real customer sees nothing — a teammate just carries on from the business phone. Start a new chat to test again.
        </p>
      )}
      <div ref={endRef} />
      <form
        className="row chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send();
        }}
      >
        <label htmlFor="msg" className="sr-only">Message</label>
        <input id="msg" autoComplete="off" maxLength={1000} placeholder={waiting ? "Waiting for a reply…" : "Type a message"} value={text} disabled={pending || waiting} onChange={(e) => setText(e.target.value)} />
        <button type="submit" disabled={pending || waiting || !text.trim()}>Send</button>
      </form>
      {error && <p className="error small" role="alert">{error}</p>}
      <div>
        <button type="button" className="secondary small-button" disabled={pending} onClick={() => start(async () => { await resetSandbox(props.token); router.refresh(); })}>
          Start a new chat
        </button>
      </div>
    </div>
  );
}

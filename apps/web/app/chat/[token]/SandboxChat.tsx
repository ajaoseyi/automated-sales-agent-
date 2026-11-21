"use client";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { resetSandbox, sendSandboxMessage } from "./actions";
import { Send } from "@/components/icons";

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
    <>
      <ol className="thread" aria-label="Chat" aria-live="polite">
        {props.messages.length === 0 && <li className="bubble interviewer">{props.greeting || "Send a message to start. Ask about a product, a price or delivery."}</li>}
        {props.messages.map((m) => (
          <li key={m.id} className={`bubble ${m.mine ? "owner" : "interviewer"}`}>
            <span className="sr-only">{m.mine ? "You: " : m.human ? "Teammate: " : "Assistant: "}</span>
            {m.human && <span className="bubble-meta">Teammate</span>}
            <Linkified text={m.text} />
          </li>
        ))}
        {waiting && <li className="typing" role="status">Typing</li>}
      </ol>
      {paused && (
        <p className="notice warn" role="status">
          <span><strong>Test note:</strong> the assistant has quietly handed this chat to your team and alerted them. A real customer sees nothing; a teammate just carries on from the business phone.</span>
        </p>
      )}
      <div ref={endRef} />
      {error && <p className="error" role="alert">{error}</p>}
      <div style={{ padding: "0 16px 12px" }}>
        <button type="button" className="text small-button" disabled={pending} onClick={() => start(async () => { await resetSandbox(props.token); router.refresh(); })}>
          Start a new chat
        </button>
      </div>
      <form
        className="phone-input"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send();
        }}
      >
        <label htmlFor="msg" className="sr-only">Message</label>
        <input id="msg" autoComplete="off" maxLength={1000} placeholder={waiting ? "Waiting for a reply…" : "Type a message"} value={text} disabled={pending || waiting} onChange={(e) => setText(e.target.value)} />
        <button type="submit" aria-label="Send" disabled={pending || waiting || !text.trim()}><Send /></button>
      </form>
    </>
  );
}

"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { answerInterview, endInterview, skipSituation, startInterview } from "./actions";
import { ArrowRight } from "@/components/icons";

export interface ChatMsg {
  id: string;
  role: "interviewer" | "owner";
  text: string;
  situation: string | null;
}

const POLL_MS = 2000;

export function InterviewChat(props: {
  businessId: string;
  agent: string;
  sessionId: string | null;
  status: "none" | "active" | "completed" | "abandoned";
  messages: ChatMsg[];
  current: string | null;
  /** Situations answered/skipped so far in this session, and total. */
  done: number;
  total: number;
  missingNow: number;
  lastError: string | null;
  readOnly: boolean;
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);
  const waiting = props.status === "active" && props.messages.at(-1)?.role === "owner";

  // While the helper is thinking, re-render from the server. Schedule the next
  // refresh only after the previous one finished: a fixed interval shorter than
  // the render time would cancel every refresh before it lands.
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (!waiting || refreshing) return;
    const t = setTimeout(() => startRefresh(() => router.refresh()), POLL_MS);
    return () => clearTimeout(t);
  }, [waiting, refreshing, router, props.messages.length]);
  // Braces matter: newer browsers return a Promise from scrollIntoView, and an
  // effect must return nothing (or a cleanup function).
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.messages.length, waiting]);

  const act = (fn: () => Promise<{ error?: string }>, after?: () => void) =>
    startTransition(async () => {
      setError(null);
      const r = await fn();
      if (r.error) setError(r.error);
      else after?.();
      router.refresh();
    });

  const mark = props.agent.slice(0, 1).toUpperCase();

  if (props.status !== "active") {
    return (
      <>
        {props.messages.length > 0 && <Thread messages={props.messages} mark={mark} />}
        {props.missingNow > 0 ? (
          <section className="card inline">
            <div className="stack-sm" style={{ flex: "1 1 320px", gap: 4 }}>
              <strong>{props.missingNow} situation{props.missingNow === 1 ? "" : "s"} still {props.missingNow === 1 ? "has" : "have"} no rule</strong>
              <span className="small muted">Answer a few quick questions, about a minute each, in your own words. English or Pidgin is fine.</span>
            </div>
            {!props.readOnly && (
              <button type="button" disabled={pending} onClick={() => act(() => startInterview(props.businessId))}>
                {pending ? "Starting…" : <>{props.messages.length ? "Answer the rest" : "Start the interview"}<ArrowRight /></>}
              </button>
            )}
          </section>
        ) : (
          <p className="notice ok">Every core situation has a rule or was skipped.&nbsp;<Link href={`/b/${props.businessId}/onboarding/protocols`}>See your answers</Link></p>
        )}
        {error && <p className="notice danger" role="alert">{error}</p>}
      </>
    );
  }

  return (
    <>
      <div className="row between">
        <span className="small muted">Question {Math.min(props.done + 1, props.total)} of {props.total}{props.current ? ` · ${props.current}` : ""}</span>
        {!props.readOnly && (
          <button type="button" className="text small-button" disabled={pending} onClick={() => act(() => endInterview(props.businessId, props.sessionId!))}>
            Finish later
          </button>
        )}
      </div>
      <Thread messages={props.messages} mark={mark} waiting={waiting} />
      {props.lastError && <p className="notice warn" role="status">{props.lastError}</p>}
      <div ref={endRef} />
      {!props.readOnly && (
        <form
          className="answer-box"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => answerInterview(props.businessId, props.sessionId!, text), () => setText(""));
          }}
        >
          <label htmlFor="answer">Your answer</label>
          <textarea
            id="answer"
            rows={3}
            maxLength={2000}
            value={text}
            placeholder={waiting ? "Waiting for the next question…" : "e.g. Suggest a similar style in stock. We restock every two weeks, so give a date if they ask."}
            disabled={waiting || pending}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit();
            }}
          />
          <div className="row">
            <button type="button" className="secondary small-button" disabled={waiting || pending} onClick={() => act(() => skipSituation(props.businessId, props.sessionId!))}>
              Skip this one
            </button>
            <span className="hint">Takes a few seconds to turn into a rule. Ctrl+Enter sends.</span>
            <button type="submit" className="small-button" disabled={waiting || pending || !text.trim()}>{pending ? "Sending…" : <>Save answer<ArrowRight /></>}</button>
          </div>
        </form>
      )}
      {error && <p className="notice danger" role="alert">{error}</p>}
    </>
  );
}

function Thread({ messages, mark, waiting }: { messages: ChatMsg[]; mark: string; waiting?: boolean }) {
  return (
    <ol className="thread card" aria-label="Interview">
      {messages.map((m) =>
        m.role === "owner" ? (
          <li key={m.id} className="bubble owner"><span className="sr-only">You: </span>{m.text}</li>
        ) : (
          <li key={m.id} className="agent-line">
            <span className="agent-mark sm" aria-hidden>{mark}</span>
            <p className="bubble"><span className="sr-only">Interviewer: </span>{m.text}</p>
          </li>
        ),
      )}
      {waiting && (
        <li className="agent-line" role="status">
          <span className="agent-mark sm" aria-hidden>{mark}</span>
          <p className="typing">Reading your answer</p>
        </li>
      )}
    </ol>
  );
}

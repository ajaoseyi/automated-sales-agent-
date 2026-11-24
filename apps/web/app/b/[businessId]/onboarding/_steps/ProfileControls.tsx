"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { deleteFaq, removeDocumentRule, saveTone } from "../actions";

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<{ error?: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (r.error) setError(r.error);
      router.refresh();
    });
  return { pending, error, act };
}

const POLL_MS = 3000;
// Free-tier models can take minutes when they're busy (503s, then fallbacks).
const POLL_FOR_MS = 5 * 60_000;

/** Refresh the page while answers are being translated, so the AI's reading shows up. Renders nothing. */
export function RefreshWhilePending() {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const [since] = useState(() => Date.now());
  useEffect(() => {
    // Next refresh only after the previous one landed; give up after a while (worker down).
    if (refreshing || Date.now() - since > POLL_FOR_MS) return;
    const t = setTimeout(() => start(() => router.refresh()), POLL_MS);
    return () => clearTimeout(t);
  }, [refreshing, router, since]);
  return null;
}

/** Stop the agent using a rule read from a document. */
export function RemoveRule({ businessId, cardId }: { businessId: string; cardId: string }) {
  const { pending, error, act } = useAct();
  return (
    <>
      {" "}
      <button type="button" className="text small-button" disabled={pending} onClick={() => act(() => removeDocumentRule(businessId, cardId))}>
        {pending ? "Removing…" : "Remove"}
      </button>
      {error && <span className="error small" role="alert"> {error}</span>}
    </>
  );
}

export function FaqList({ businessId, faqs, readOnly }: { businessId: string; faqs: { q: string; a: string }[]; readOnly: boolean }) {
  const { pending, error, act } = useAct();
  return (
    <>
      <ul className="plain faq-list">
        {faqs.map((f, i) => (
          <li key={`${i}-${f.q}`}>
            <span><strong>{f.q}</strong><span>{f.a}</span></span>
            {!readOnly && <button type="button" className="text small-button" disabled={pending} onClick={() => act(() => deleteFaq(businessId, i))}>Remove</button>}
          </li>
        ))}
      </ul>
      {error && <p className="error small" role="alert">{error}</p>}
    </>
  );
}

const TONE_PRESETS: { label: string; text: string }[] = [
  { label: "Friendly & warm", text: "Warm and polite, like a helpful big sister." },
  { label: "Short & direct", text: "Short, clear answers. No long paragraphs." },
  { label: "Pidgin-friendly", text: "Light Pidgin is fine if the customer uses it." },
];

export function ToneEditor({ businessId, tone, readOnly, agent }: { businessId: string; tone: string; readOnly: boolean; agent: string }) {
  const { pending, error, act } = useAct();
  const [text, setText] = useState(tone);
  return (
    <div className="field">
      <label htmlFor="tone">How should {agent} sound?</label>
      <textarea id="tone" rows={3} maxLength={600} value={text} disabled={readOnly} placeholder="e.g. Warm and polite, like a big sister. Light pidgin is fine if the customer uses it. Never pushy." onChange={(e) => setText(e.target.value)} aria-describedby="tone-hint" />
      <p id="tone-hint" className="hint">A sentence or two is enough. Filled in from your WhatsApp chats if you upload one.</p>
      {!readOnly && (
        <div className="row between">
          <div className="preset-row" role="group" aria-label="Add a tone">
            {TONE_PRESETS.map((t) => (
              <button key={t.label} type="button" className="quiet" disabled={text.includes(t.text)} onClick={() => setText((v) => (v.trim() ? `${v.trim()} ${t.text}` : t.text))}>{t.label}</button>
            ))}
          </div>
          <button type="button" className="small-button" disabled={pending || text === tone} onClick={() => act(() => saveTone(businessId, text))}>{pending ? "Saving…" : "Save tone"}</button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}

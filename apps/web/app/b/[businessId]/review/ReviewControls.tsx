"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { approveAllPending, deleteFaq, publishProfile, saveTone, updateCard } from "./actions";

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (fn: () => Promise<{ error?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (r.error) setError(r.error);
      else after?.();
      router.refresh();
    });
  return { pending, error, act };
}

export interface CardView {
  id: string;
  rule: string;
  status: "draft" | "approved" | "rejected";
  visibility: "public" | "internal";
  source: string;
  ownerWords: string | null;
  evidence: string | null;
}

const STATUS_LABEL = { draft: "Needs review", approved: "Approved", rejected: "Rejected" } as const;

export function ReviewCard({ businessId, card, readOnly }: { businessId: string; card: CardView; readOnly: boolean }) {
  const { pending, error, act } = useAct();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(card.rule);
  return (
    <li className={`review-card status-${card.status}`}>
      <div className="row" style={{ gap: 8 }}>
        <span className={`chip chip-${card.status}`}>{STATUS_LABEL[card.status]}</span>
        <span className="chip chip-info">{card.source}</span>
        {card.visibility === "internal" && <span className="chip">Internal · never told to customers</span>}
      </div>
      {editing ? (
        <div className="stack-sm">
          <label htmlFor={`edit-${card.id}`} className="tiny muted">Rule</label>
          <textarea id={`edit-${card.id}`} rows={3} maxLength={1000} value={text} style={{ background: "var(--sunk)" }} onChange={(e) => setText(e.target.value)} />
          <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="quiet small-button" disabled={pending} onClick={() => { setText(card.rule); setEditing(false); }}>Cancel</button>
            <button type="button" className="small-button" disabled={pending || !text.trim()} onClick={() => act(() => updateCard(businessId, card.id, { rule_summary: text }), () => setEditing(false))}>Save &amp; approve</button>
          </div>
        </div>
      ) : (
        <p className={`rule ${card.status === "rejected" ? "struck" : ""}`}>{card.rule}</p>
      )}
      {(card.ownerWords || card.evidence) && (
        <details>
          <summary>Where this came from</summary>
          {card.evidence ? <p className="evidence">{card.evidence}</p> : <p className="evidence">“{card.ownerWords}”</p>}
        </details>
      )}
      {!readOnly && !editing && (
        <div className="card-actions">
          {card.status !== "approved" && <button type="button" className="small-button" disabled={pending} onClick={() => act(() => updateCard(businessId, card.id, { status: "approved" }))}>Approve</button>}
          <button type="button" className="secondary small-button" disabled={pending} onClick={() => setEditing(true)}>Edit</button>
          <button
            type="button"
            className="quiet small-button"
            disabled={pending}
            onClick={() => act(() => updateCard(businessId, card.id, { visibility: card.visibility === "internal" ? "public" : "internal" }))}
          >
            {card.visibility === "internal" ? "Allow telling customers" : "Keep internal"}
          </button>
          {card.status !== "rejected" && <button type="button" className="danger-text small-button" disabled={pending} onClick={() => act(() => updateCard(businessId, card.id, { status: "rejected" }))}>Reject</button>}
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </li>
  );
}

/** Publish actions, shown inside the Rules hero. */
export function PublishBar({ businessId, pendingCount, approvedCount, readOnly, hasDraftChanges, nextVersion }: { businessId: string; pendingCount: number; approvedCount: number; readOnly: boolean; hasDraftChanges: boolean; nextVersion: number }) {
  const { pending, error, act } = useAct();
  if (readOnly) return null;
  return (
    <div className="publish-bar">
      <div className="row">
        {pendingCount > 0 && (
          <button type="button" className="secondary" disabled={pending} onClick={() => act(() => approveAllPending(businessId))}>Approve all {pendingCount}</button>
        )}
        <button type="button" className="accent" disabled={pending || pendingCount > 0 || approvedCount === 0 || !hasDraftChanges} onClick={() => act(() => publishProfile(businessId))}>
          {pending ? "Publishing…" : `Publish version ${nextVersion}`}
        </button>
      </div>
      {error && <p className="small" role="alert" style={{ color: "var(--marigold)" }}>{error}</p>}
    </div>
  );
}

export function FaqList({ businessId, faqs, readOnly }: { businessId: string; faqs: { q: string; a: string }[]; readOnly: boolean }) {
  const { pending, error, act } = useAct();
  if (!faqs.length) return <p className="small muted">No FAQs found in your documents yet.</p>;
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
    <>
      <label htmlFor="tone" className="small muted" style={{ fontWeight: 400 }}>How should {agent} sound? A sentence or two is enough. Found in your WhatsApp chats, or write your own.</label>
      <textarea id="tone" rows={4} maxLength={600} value={text} disabled={readOnly} style={{ background: "var(--sunk)" }} placeholder="e.g. Warm and polite, like a big sister. Light pidgin is fine if the customer uses it. Never pushy." onChange={(e) => setText(e.target.value)} />
      {!readOnly && (
        <div className="row between">
          <div className="preset-row" role="group" aria-label="Add a tone">
            {TONE_PRESETS.map((t) => (
              <button key={t.label} type="button" className="quiet" disabled={text.includes(t.text)} onClick={() => setText((v) => (v.trim() ? `${v.trim()} ${t.text}` : t.text))}>{t.label}</button>
            ))}
          </div>
          <button type="button" className="small-button" disabled={pending || text === tone} onClick={() => act(() => saveTone(businessId, text))}>Save tone</button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </>
  );
}

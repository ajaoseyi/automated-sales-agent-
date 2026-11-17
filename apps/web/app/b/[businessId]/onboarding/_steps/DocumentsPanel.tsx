"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deleteDocument } from "../actions";

export interface DocItem {
  id: string;
  name: string;
  type: string;
  size: number;
}

const TYPE_LABEL: Record<string, string> = { pdf: "PDF", docx: "Word", txt: "Text", csv: "CSV", image: "Image", whatsapp: "WhatsApp chat" };
const fmtSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** Uploads go straight to the API (separate from the step's Save), one file at a time. */
export function DocumentsPanel({ businessId, docs, readOnly, maxMb }: { businessId: string; docs: DocItem[]; readOnly: boolean; maxMb: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [, startTransition] = useTransition();

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    const errs: string[] = [];
    for (const f of list) {
      if (f.size > maxMb * 1024 * 1024) {
        errs.push(`${f.name}: larger than ${maxMb} MB.`);
        continue;
      }
      setBusy(`Uploading ${f.name}…`);
      const body = new FormData();
      body.append("file", f);
      try {
        const r = await fetch(`/api/b/${businessId}/documents`, { method: "POST", body });
        if (!r.ok) {
          const j = (await r.json().catch(() => ({}))) as { error?: string };
          errs.push(`${f.name}: ${j.error ?? `upload failed (${r.status})`}`);
        }
      } catch {
        errs.push(`${f.name}: network error.`);
      }
    }
    setBusy(null);
    setErrors(errs);
    if (input.current) input.current.value = "";
    startTransition(() => router.refresh());
  }

  async function remove(d: DocItem) {
    if (!confirm(`Delete “${d.name}”?`)) return;
    setBusy(`Deleting ${d.name}…`);
    const res = await deleteDocument(businessId, d.id);
    setBusy(null);
    setErrors(res.error ? [res.error] : []);
    startTransition(() => router.refresh());
  }

  return (
    <div className="stack">
      {!readOnly && (
        <div
          className={`dropzone${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void upload(e.dataTransfer.files);
          }}
        >
          <p><strong>Drop files here</strong> or</p>
          <label className="button secondary file-button">
            Choose files
            <input ref={input} type="file" multiple className="sr-only" accept=".pdf,.docx,.txt,.csv,.png,.jpg,.jpeg,.webp" onChange={(e) => e.target.files && upload(e.target.files)} />
          </label>
          <p className="muted small">
            Policies, price lists, FAQs, or a WhatsApp chat export (.txt). PDF, Word, TXT, CSV or images, up to {maxMb} MB each. Files are encrypted when stored.
          </p>
        </div>
      )}
      <p className="small" role="status" aria-live="polite">{busy}</p>
      {errors.length > 0 && (
        <ul className="error small error-list" role="alert">
          {errors.map((e, i) => <li key={i}>{e}</li>)}
        </ul>
      )}
      {docs.length === 0 ? (
        <p className="muted empty">No documents uploaded yet.</p>
      ) : (
        <ul className="plain doc-list">
          {docs.map((d) => (
            <li key={d.id} className="row" style={{ justifyContent: "space-between" }}>
              <span>
                <strong>{d.name}</strong> <span className="badge">{TYPE_LABEL[d.type] ?? d.type}</span> <span className="muted small">{fmtSize(d.size)}</span>
              </span>
              {!readOnly && (
                <button type="button" className="secondary small-button" onClick={() => remove(d)} disabled={!!busy}>Delete</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

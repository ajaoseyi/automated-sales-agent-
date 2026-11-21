"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteDocument, retryDocument } from "../actions";
import { Close, Upload } from "@/components/icons";

export interface DocItem {
  id: string;
  name: string;
  type: string;
  size: number;
  status: "pending" | "processing" | "done" | "failed" | "unsupported";
  error: string | null;
  /** Rules + FAQs found, when read. */
  found: { rules: number; faqs: number; tone: boolean; dropped: number } | null;
}

/** Re-render from the server every few seconds while any document is still being read. */
const POLL_MS = 4000;

function StatusLine({ d }: { d: DocItem }) {
  if (d.status === "pending" || d.status === "processing")
    return <span className="doc-status reading" role="status">{d.error ?? (d.status === "processing" ? "Reading…" : "Waiting to be read…")}</span>;
  if (d.status === "done" && d.found) {
    const bits = [`${d.found.rules} rule${d.found.rules === 1 ? "" : "s"}`];
    if (d.found.faqs) bits.push(`${d.found.faqs} FAQ${d.found.faqs === 1 ? "" : "s"}`);
    if (d.found.tone) bits.push("tone of voice");
    return <span className="doc-status ok">Read · found {bits.join(", ")}</span>;
  }
  return <span className="doc-status bad">{d.error ?? "Couldn't read this file."}</span>;
}

const TYPE_LABEL: Record<string, string> = { pdf: "PDF", docx: "Word", txt: "Text", csv: "CSV", image: "Image", whatsapp: "WhatsApp chat" };
const TYPE_TILE: Record<string, string> = { pdf: "PDF", docx: "DOC", txt: "TXT", csv: "CSV", image: "IMG", whatsapp: "WA" };
const fmtSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** Uploads go straight to the API (separate from the step's Save), one file at a time. */
export function DocumentsPanel({ businessId, docs, readOnly, maxMb }: { businessId: string; docs: DocItem[]; readOnly: boolean; maxMb: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [, startTransition] = useTransition();
  const reading = docs.some((d) => d.status === "pending" || d.status === "processing");
  // Next refresh only after the previous one landed (an interval shorter than
  // the page's render time would cancel each refresh before it completes).
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (!reading || refreshing) return;
    const t = setTimeout(() => startRefresh(() => router.refresh()), POLL_MS);
    return () => clearTimeout(t);
  }, [reading, refreshing, router, docs]);

  async function retry(d: DocItem) {
    setBusy(`Retrying ${d.name}…`);
    const res = await retryDocument(businessId, d.id);
    setBusy(null);
    setErrors(res.error ? [res.error] : []);
    startTransition(() => router.refresh());
  }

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
    <>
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
          <Upload />
          <strong>
            Drop files here or{" "}
            <label className="link-button" style={{ fontWeight: 600 }}>
              choose files
              <input ref={input} type="file" multiple className="sr-only" accept=".pdf,.docx,.txt,.csv,.png,.jpg,.jpeg,.webp" onChange={(e) => e.target.files && upload(e.target.files)} />
            </label>
          </strong>
          <p>Policies, price lists, FAQs, a WhatsApp chat export (.txt), PDF, Word, TXT, CSV or images. Up to {maxMb} MB each, encrypted when stored.</p>
        </div>
      )}
      {busy && <p className="small muted" role="status" aria-live="polite">{busy}</p>}
      {errors.length > 0 && (
        <ul className="error small error-list" role="alert">
          {errors.map((e, i) => <li key={i}>{e}</li>)}
        </ul>
      )}
      {docs.length === 0 ? (
        readOnly && <p className="empty">No documents uploaded yet.</p>
      ) : (
        <ul className="doc-list">
          {docs.map((d) => (
            <li key={d.id} className="doc-row">
              <span className="doc-type" aria-hidden>{TYPE_TILE[d.type] ?? "FILE"}</span>
              <span className="doc-main">
                <strong>{d.name}</strong>
                <span className="tiny muted">{TYPE_LABEL[d.type] ?? d.type} · {fmtSize(d.size)}</span>
                <StatusLine d={d} />
              </span>
              {!readOnly && (
                <span className="doc-actions">
                  {(d.status === "failed" || (d.status === "pending" && d.error?.startsWith("Waiting"))) && (
                    <button type="button" className="secondary small-button" onClick={() => retry(d)} disabled={!!busy}>Retry</button>
                  )}
                  <button type="button" className="icon-button" aria-label={`Remove ${d.name}`} onClick={() => remove(d)} disabled={!!busy}><Close /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

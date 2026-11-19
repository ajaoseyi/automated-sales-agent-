"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createTestLink, revokeTestLink } from "./test-links";

export interface LinkRow { id: string; label: string | null; created: string }

/** "Try your agent": create a private test-chat link (shown once) and turn old ones off. */
export function TestLinks({ businessId, links, readOnly }: { businessId: string; links: LinkRow[]; readOnly: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack">
      {fresh && (
        <div className="preview">
          <p className="small"><strong>Your test link</strong> — copy it now; it won&apos;t be shown again. Anyone with it can chat with your agent.</p>
          <div className="row">
            <input readOnly value={fresh} aria-label="Test chat link" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="secondary small-button" onClick={() => { void navigator.clipboard?.writeText(fresh); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
            <a className="button small-button" href={fresh} target="_blank" rel="noopener noreferrer">Open</a>
          </div>
        </div>
      )}
      {links.length > 0 && (
        <ul className="plain">
          {links.map((l) => (
            <li key={l.id} className="row" style={{ justifyContent: "space-between" }}>
              <span>{l.label ?? "Test link"} <span className="muted small">· created {l.created}</span></span>
              {!readOnly && (
                <button type="button" className="secondary small-button" disabled={pending} onClick={() => start(async () => { const r = await revokeTestLink(businessId, l.id); if (r.error) setError(r.error); router.refresh(); })}>
                  Turn off
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <div>
          <button type="button" disabled={pending} onClick={() => start(async () => { setError(null); setCopied(false); const r = await createTestLink(businessId, "Test link"); if (r.error) setError(r.error); else setFresh(r.url ?? null); router.refresh(); })}>
            {pending ? "Creating…" : "Create a test chat link"}
          </button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}

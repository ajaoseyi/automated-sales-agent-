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
    <>
      {fresh && (
        <div className="stack-sm">
          <p className="tiny"><strong>Your test link.</strong> Copy it now; it won&apos;t be shown again. Anyone with it can chat with your agent.</p>
          <div className="link-box">
            <input readOnly value={fresh} aria-label="Test chat link" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="quiet" onClick={() => { void navigator.clipboard?.writeText(fresh); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
          </div>
          <a className="button small-button" href={fresh} target="_blank" rel="noopener noreferrer">Open test chat</a>
        </div>
      )}
      {links.length > 0 && (
        <ul className="plain">
          {links.map((l) => (
            <li key={l.id} className="row between">
              <span className="small">{l.label ?? "Test link"} <span className="muted tiny">· created {l.created}</span></span>
              {!readOnly && (
                <button type="button" className="text small-button" disabled={pending} onClick={() => start(async () => { const r = await revokeTestLink(businessId, l.id); if (r.error) setError(r.error); router.refresh(); })}>
                  Turn off
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && !fresh && (
        <button type="button" className="small-button push" disabled={pending} onClick={() => start(async () => { setError(null); setCopied(false); const r = await createTestLink(businessId, "Test link"); if (r.error) setError(r.error); else setFresh(r.url ?? null); router.refresh(); })}>
          {pending ? "Creating…" : "Create a test chat link"}
        </button>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </>
  );
}

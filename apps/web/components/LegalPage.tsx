/**
 * Plain public page for policy text (privacy, data deletion). Styles are inline
 * so the page renders correctly even where only the HTML route is public
 * (nginx exposes /privacy and /data-deletion, not the app's asset paths).
 */
export const LEGAL_UPDATED = "18 November 2026";

/** Contact shown on the policy pages. Set PRIVACY_CONTACT_EMAIL in the server env. */
export function privacyContact(): string | null {
  return process.env.PRIVACY_CONTACT_EMAIL || null;
}

const css = `
  body { background: #F6F3EC; }
  .legal { max-width: 720px; margin: 0 auto; padding: 40px 16px 64px; font-family: Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.6; color: #14152B; }
  .legal h1 { font-size: 2.25rem; line-height: 1.1; letter-spacing: -0.03em; font-weight: 800; margin: 0 0 6px; }
  .legal h2 { font-size: 1.25rem; letter-spacing: -0.01em; margin: 32px 0 8px; }
  .legal p, .legal li { margin: 0 0 10px; }
  .legal .muted { color: #55576E; }
  .legal a { color: #3340B0; }
  @media (prefers-color-scheme: dark) { body { background: #11154A; } .legal { color: #F6F3EC; } .legal .muted { color: #B6B9DE; } .legal a { color: #8C95E0; } }
`;

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="legal">
      <style>{css}</style>
      <h1>{title}</h1>
      <p className="muted">Last updated: {LEGAL_UPDATED}</p>
      {children}
    </main>
  );
}

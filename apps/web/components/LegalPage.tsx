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
  .legal { max-width: 720px; margin: 0 auto; padding: 32px 16px 64px; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.6; color: #1b1f1d; }
  .legal h1 { font-size: 1.75rem; margin: 0 0 4px; }
  .legal h2 { font-size: 1.15rem; margin: 28px 0 8px; }
  .legal p, .legal li { margin: 0 0 10px; }
  .legal .muted { color: #5f6b66; }
  .legal a { color: #0f7b5f; }
  @media (prefers-color-scheme: dark) { body { background: #111513; } .legal { color: #e7ece9; } .legal .muted { color: #9aa8a1; } .legal a { color: #3fbf96; } }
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

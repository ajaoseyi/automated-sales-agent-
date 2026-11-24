"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { Logo } from "@/components/TopBar";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  // Production masks Server Component messages; only show the detail in dev.
  const detail = process.env.NODE_ENV !== "production" && error instanceof Error ? error.message : null;
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;

  return (
    <main className="split-form">
      <div className="stack">
        <Logo href="/dashboard" />
        <div className="stack-sm" role="alert">
          <h2>Something went wrong</h2>
          <p className="muted">We couldn&apos;t load this page. It&apos;s usually temporary, so try again in a moment.</p>
          {detail && <p className="error">{detail}</p>}
          {digest && <p className="tiny muted">Reference: {digest}</p>}
        </div>
        <div className="row">
          <button type="button" onClick={() => retry()}>Try again</button>
        </div>
      </div>
    </main>
  );
}

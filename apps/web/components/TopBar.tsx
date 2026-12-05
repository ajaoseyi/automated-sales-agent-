import Link from "next/link";
import { AppNav } from "./AppNav";
import { HandoffAlerts } from "./HandoffAlerts";
import { SignOut } from "./SignOut";
import { BRAND, BRAND_WORDMARK } from "@/lib/brand";

export function Logo({ href = "/dashboard", onDark = false }: { href?: string; onDark?: boolean }) {
  return (
    <Link href={href} className={`logo${onDark ? " on-dark" : ""}`} aria-label={`${BRAND} home`}>
      <span className="logo-mark" aria-hidden />
      <span className="logo-word">{BRAND_WORDMARK}</span>
    </Link>
  );
}

const initials = (email: string) => {
  const name = email.split("@")[0] ?? "";
  const parts = name.split(/[._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase() || "?";
};

/**
 * Signed-in header: logo, current business, section nav, account menu.
 * Also hosts the browser handoff alerts, so every dashboard page listens.
 */
export function TopBar({ email, business }: { email: string; business?: { id: string; name: string } }) {
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <div className="app-header-left">
            <Logo href={business ? `/b/${business.id}` : "/dashboard"} />
            {business && <Link href="/dashboard" className="biz-pill" title="Switch business">{business.name}</Link>}
          </div>
          {business && <AppNav businessId={business.id} />}
          <details className="account">
            <summary aria-label="Account menu">{initials(email)}</summary>
            <div className="account-menu">
              <span className="email">Signed in as {email}</span>
              <Link href="/dashboard">All businesses</Link>
              <SignOut />
            </div>
          </details>
        </div>
      </header>
      <HandoffAlerts vapidKey={process.env.VAPID_PUBLIC_KEY?.trim() || null} />
    </>
  );
}

import Link from "next/link";
import { HandoffAlerts } from "./HandoffAlerts";
import { SignOut } from "./SignOut";

/** Signed-in header. Also hosts the browser handoff alerts, so every dashboard page listens. */
export function TopBar({ email }: { email: string }) {
  return (
    <>
      <header className="topbar">
        <Link href="/dashboard" className="brand">Sales Agent</Link>
        <div className="row"><span className="muted topbar-email">{email}</span><SignOut /></div>
      </header>
      <HandoffAlerts />
    </>
  );
}

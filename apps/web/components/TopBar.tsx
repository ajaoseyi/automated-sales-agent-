import Link from "next/link";
import { SignOut } from "./SignOut";

export function TopBar({ email }: { email: string }) {
  return (
    <header className="topbar">
      <Link href="/dashboard" className="brand">Sales Agent</Link>
      <div className="row"><span className="muted topbar-email">{email}</span><SignOut /></div>
    </header>
  );
}

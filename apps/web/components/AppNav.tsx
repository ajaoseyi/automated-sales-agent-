"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Section nav for one business. Inside setup it becomes a single "Save and exit". */
export function AppNav({ businessId }: { businessId: string }) {
  const path = usePathname() ?? "";
  const base = `/b/${businessId}`;
  if (path.startsWith(`${base}/onboarding`)) {
    return <Link href={base} className="header-link">Save and exit</Link>;
  }
  const items = [
    { href: base, label: "Overview", active: path === base },
    { href: `${base}/onboarding`, label: "Setup", active: false },
    { href: `${base}/review`, label: "Rules", active: path.startsWith(`${base}/review`) || path.startsWith(`${base}/interview`) },
    { href: `${base}/connections`, label: "Connections", active: path.startsWith(`${base}/connections`) },
  ];
  return (
    <nav aria-label="Main" className="app-nav">
      {items.map((i) => (
        <Link key={i.label} href={i.href} aria-current={i.active ? "page" : undefined}>{i.label}</Link>
      ))}
    </nav>
  );
}

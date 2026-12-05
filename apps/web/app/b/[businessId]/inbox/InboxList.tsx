import Link from "next/link";
import type { InboxFilter, InboxRow } from "@sa/db";
import { PushControl } from "@/components/PushControl";

/** "2348031234567" -> "+234 803 123 4567"; other ids as they are. */
export function formatNumber(n: string) {
  const d = n.replace(/\D/g, "");
  if (d.startsWith("234") && d.length === 13) return `+234 ${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}`;
  return /^\d{8,}$/.test(n) ? `+${n}` : "Test chat visitor";
}

export const customerLabel = (r: { customerName: string | null; customerNumber: string; channel: string }) =>
  r.channel === "sandbox" ? (r.customerName ?? "Test chat") : (r.customerName ?? formatNumber(r.customerNumber));

/** "14:05" today, "Mon" this week, else "12 Nov". */
export function shortTime(isoTime: string, now = new Date()) {
  const d = new Date(isoTime);
  const opts = { timeZone: "Africa/Lagos" } as const;
  const day = (x: Date) => x.toLocaleDateString("en-NG", opts);
  if (day(d) === day(now)) return d.toLocaleTimeString("en-NG", { ...opts, hour: "2-digit", minute: "2-digit", hour12: false });
  if (now.getTime() - d.getTime() < 6 * 86400_000) return d.toLocaleDateString("en-NG", { ...opts, weekday: "short" });
  return d.toLocaleDateString("en-NG", { ...opts, day: "numeric", month: "short" });
}

const FILTERS: { key: InboxFilter; label: string }[] = [
  { key: "needs_person", label: "Needs a person" },
  { key: "mine", label: "Mine" },
  { key: "all", label: "All" },
];

const preview = (r: InboxRow) => {
  const who = r.lastSender === "agent" ? "AI: " : r.lastSender === "human" ? "You: " : "";
  return `${who}${(r.lastText ?? "").replace(/\s+/g, " ").slice(0, 90)}`;
};

export function InboxList(props: {
  businessId: string;
  rows: InboxRow[];
  filter: InboxFilter;
  search: string;
  needsPerson: number;
  activeId?: string;
}) {
  const vapidKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
  const base = `/b/${props.businessId}/inbox`;
  const qs = (f: InboxFilter, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ ...(f !== "all" ? { f } : {}), ...(props.search ? { q: props.search } : {}), ...extra });
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  return (
    <aside className="inbox-list" aria-label="Conversations">
      <div className="inbox-list-head">
        <h1 className="inbox-title">Inbox</h1>
        <PushControl vapidKey={vapidKey} />
        <form action={base} method="get" role="search" className="inbox-search">
          {props.filter !== "all" && <input type="hidden" name="f" value={props.filter} />}
          <label className="sr-only" htmlFor="inbox-q">Search by name or number</label>
          <input id="inbox-q" name="q" type="search" placeholder="Search name or number" defaultValue={props.search} />
        </form>
        <nav className="inbox-filters" aria-label="Filter conversations">
          {FILTERS.map((f) => (
            <Link key={f.key} href={`${base}${qs(f.key)}`} aria-current={props.filter === f.key ? "page" : undefined}>
              {f.label}
              {f.key === "needs_person" && props.needsPerson > 0 && <span className="count-badge">{props.needsPerson}</span>}
            </Link>
          ))}
        </nav>
      </div>
      {props.rows.length === 0 ? (
        <p className="inbox-empty small muted">
          {props.search ? "No chats match that search." : props.filter === "needs_person" ? "Nobody is waiting for a person. The AI is handling every chat." : props.filter === "mine" ? "You haven't replied in any chat yet." : "No conversations yet. They'll show up here as customers message you."}
        </p>
      ) : (
        <ul className="inbox-rows">
          {props.rows.map((r) => (
            <li key={r.id}>
              <Link href={`${base}/${r.id}${qs(props.filter)}`} className={`inbox-row${r.id === props.activeId ? " active" : ""}`} aria-current={r.id === props.activeId ? "page" : undefined}>
                <span className="inbox-row-top">
                  <strong className="inbox-name">
                    {r.unread && <span className="unread-dot" aria-label="Unread" />}
                    {customerLabel(r)}
                  </strong>
                  <time className="tiny muted" dateTime={r.lastMessageAt}>{shortTime(r.lastMessageAt)}</time>
                </span>
                <span className="inbox-preview small muted">{preview(r) || "No messages"}</span>
                <span className="inbox-tags">
                  {r.status === "paused_for_human" ? <span className="chip chip-warn">Needs a person</span> : <span className="chip chip-info">AI</span>}
                  {r.channel === "sandbox" && <span className="chip">Test</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

export function parseFilter(f: string | undefined): InboxFilter {
  return f === "needs_person" || f === "mine" ? f : "all";
}

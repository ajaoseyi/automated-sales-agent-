import Link from "next/link";
import { notFound } from "next/navigation";
import { canReplyNow, formatNaira, loadThread, markRead } from "@sa/db";
import { requireMember, tenant } from "@/lib/session";
import { AutoRefresh } from "../AutoRefresh";
import { loadInboxList } from "../data";
import { customerLabel, formatNumber, InboxList, parseFilter } from "../InboxList";
import { ThreadView } from "../ThreadView";

export const dynamic = "force-dynamic";

const ORDER_STATUS: Record<string, string> = { pending_payment: "Not paid yet", paid: "Paid", fulfilled: "Completed", cancelled: "Cancelled" };

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; conversationId: string }>;
  searchParams: Promise<{ f?: string; q?: string }>;
}) {
  const { businessId, conversationId } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(conversationId)) notFound();
  const { user } = await requireMember(businessId);
  const filter = parseFilter(sp.f);
  const search = (sp.q ?? "").slice(0, 60);

  const data = await tenant(businessId, async (trx) => {
    const thread = await loadThread(trx, conversationId);
    if (!thread) return null;
    await markRead(trx, businessId, user.id, conversationId);
    return { thread, list: await loadInboxList(trx, businessId, user.id, filter, search) };
  });
  if (!data) notFound();
  const t = data.thread;
  const back = `/b/${businessId}/inbox${filter !== "all" || search ? `?${new URLSearchParams({ ...(filter !== "all" ? { f: filter } : {}), ...(search ? { q: search } : {}) })}` : ""}`;
  const facts = Object.entries(t.facts).filter(([, v]) => typeof v === "string" && v.trim()) as [string, string][];
  const items = Array.isArray(t.order?.items) ? (t.order!.items as { qty: number; name: string; option?: string | null }[]) : [];

  return (
    <main className="inbox has-thread">
      <AutoRefresh ms={4_000} />
      <InboxList businessId={businessId} rows={data.list.rows} filter={filter} search={search} needsPerson={data.list.needsPerson} activeId={conversationId} />
      <section className="inbox-pane" aria-label={`Chat with ${customerLabel(t)}`}>
        <header className="thread-head">
          <Link href={back} className="thread-back" aria-label="Back to all chats">←</Link>
          <div className="thread-who">
            <h2>{customerLabel(t)}</h2>
            <span className="tiny muted">
              {t.channel === "sandbox" ? "Test chat (not a real customer)" : <><span className="mono">{formatNumber(t.customerNumber)}</span> · WhatsApp</>}
            </span>
          </div>
        </header>
        <ThreadView
          businessId={businessId}
          conversationId={conversationId}
          aiOn={t.status === "agent"}
          closed={t.status === "closed"}
          escalationReason={t.status === "paused_for_human" ? t.escalationReason : null}
          canReply={canReplyNow(t)}
          windowClosesAt={t.windowClosesAt}
          sandbox={t.channel === "sandbox"}
          takeoverAt={t.takeoverAt}
          messages={t.messages.map((m) => ({
            id: m.id,
            mine: m.direction === "outbound",
            sender: m.sender,
            senderName: m.senderName,
            text: m.text,
            imageId: m.mediaRef?.startsWith("product_image:") ? m.mediaRef.slice("product_image:".length) : null,
            status: m.status,
            error: m.error,
            at: m.createdAt,
          }))}
        />
        {(t.summary || facts.length > 0 || t.order) && (
          <details className="thread-context">
            <summary>What the AI knows about this chat</summary>
            <div className="stack-sm">
              {t.summary && <p className="small">{t.summary}</p>}
              {facts.length > 0 && (
                <ul className="kv">
                  {facts.map(([k, v]) => <li key={k}><span>{k.replace(/_/g, " ")}</span><span>{v}</span></li>)}
                </ul>
              )}
              {t.order && (
                <p className="small">
                  <strong>Order:</strong> {items.map((i) => `${i.qty} × ${i.name}${i.option ? ` (${i.option})` : ""}`).join(", ") || "items"} · {formatNaira(t.order.totalKobo)} · {ORDER_STATUS[t.order.status] ?? t.order.status}
                </p>
              )}
            </div>
          </details>
        )}
      </section>
    </main>
  );
}

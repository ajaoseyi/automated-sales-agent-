import { requireMember, tenant } from "@/lib/session";
import { AutoRefresh } from "./AutoRefresh";
import { loadInboxList } from "./data";
import { InboxList, parseFilter } from "./InboxList";
import { Chat } from "@/components/icons";

export const dynamic = "force-dynamic";

export default async function InboxPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ f?: string; q?: string }> }) {
  const { businessId } = await params;
  const sp = await searchParams;
  const { user } = await requireMember(businessId);
  const filter = parseFilter(sp.f);
  const search = (sp.q ?? "").slice(0, 60);
  const list = await tenant(businessId, (trx) => loadInboxList(trx, businessId, user.id, filter, search));
  return (
    <main className="inbox">
      <AutoRefresh ms={15_000} />
      <InboxList businessId={businessId} rows={list.rows} filter={filter} search={search} needsPerson={list.needsPerson} />
      <section className="inbox-pane inbox-placeholder" aria-label="Conversation">
        <Chat size={36} />
        <p className="muted">Pick a chat to read it and reply.</p>
        <p className="tiny muted">The AI answers every chat until a person steps in. Replying here turns the AI off for that chat; tick “AI replies” to hand it back.</p>
      </section>
    </main>
  );
}

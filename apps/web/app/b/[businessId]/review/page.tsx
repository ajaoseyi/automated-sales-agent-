import Link from "next/link";
import { coverageCounts, sql } from "@sa/db";
import { loadDraftProfile } from "@/lib/profile";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { FaqList, PublishBar, ReviewCard, ToneEditor, type CardView } from "./ReviewControls";

export const dynamic = "force-dynamic";

export default async function ReviewPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { role } = await requireMember(businessId);
  const readOnly = !canEdit(role);

  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "identity"]).where("id", "=", businessId).executeTakeFirstOrThrow();
    const draft = await loadDraftProfile(trx);
    const live = await trx.selectFrom("profile_versions").select(["id", "version", "approved_at"]).where("business_id", "=", businessId).where("status", "=", "approved").executeTakeFirst();
    const cards = draft.versionId
      ? await trx
          .selectFrom("protocol_cards")
          .leftJoin("documents", (j) => j.on(sql<boolean>`documents.id::text = protocol_cards.source_ref`))
          .select([
            "protocol_cards.id",
            "protocol_cards.situation_key",
            "protocol_cards.title",
            "protocol_cards.rule_summary",
            "protocol_cards.owner_words",
            "protocol_cards.evidence",
            "protocol_cards.visibility",
            "protocol_cards.status",
            "protocol_cards.source",
            "protocol_cards.updated_at",
            "documents.original_name",
            "documents.type as doc_type",
          ])
          .where("protocol_cards.profile_version_id", "=", draft.versionId)
          .orderBy("protocol_cards.created_at")
          .execute()
      : [];
    // Anything changed in the draft since the live version was published?
    const changed = live?.approved_at ? cards.some((c) => new Date(c.updated_at as unknown as string).getTime() > new Date(live.approved_at!).getTime()) || cards.some((c) => c.status === "draft") : cards.length > 0;
    return { business, draft, live, cards, changed };
  });

  const cov = coverageCounts(data.draft.coverage);
  const sourceLabel = (c: (typeof data.cards)[number]) =>
    c.source === "form" ? "Your setup answer" : c.source === "interview" ? "Interview answer" : c.doc_type === "whatsapp" ? `Seen in ${c.original_name}` : `From ${c.original_name ?? "a document"}`;
  const view = (c: (typeof data.cards)[number]): CardView => ({
    id: c.id,
    rule: c.rule_summary,
    status: c.status,
    visibility: c.visibility,
    source: sourceLabel(c),
    ownerWords: c.source === "document" ? null : c.owner_words,
    evidence: c.evidence,
  });
  const pending = data.cards.filter((c) => c.status === "draft").length;
  const approved = data.cards.filter((c) => c.status === "approved").length;
  const bySituation = data.draft.situations
    .map((s) => ({ s, cards: data.cards.filter((c) => c.situation_key === s.key) }))
    .filter((g) => g.cards.length || (data.draft.coverage[g.s.key] && !g.s.is_supporting));
  const other = data.cards.filter((c) => !c.situation_key);

  const identity = (data.business.identity ?? {}) as Record<string, unknown>;
  const agent = typeof identity.agent_name === "string" && identity.agent_name.trim() ? identity.agent_name.trim() : "your agent";
  const gaps = cov.missing + cov.partial;
  const pct = cov.total ? Math.round((cov.covered / cov.total) * 100) : 0;
  const liveDate = data.live?.approved_at ? new Date(data.live.approved_at).toLocaleDateString("en-NG", { day: "numeric", month: "short" }) : null;
  const nextVersion = (data.live?.version ?? 0) + 1;

  return (
    <main className="shell">
      <div className="page-head split">
        <div className="page-head">
          <h1>Rules</h1>
          <p>What {agent} does in each situation. Changes only reach customers after you publish.</p>
        </div>
        {gaps > 0 && !readOnly && <Link href={`/b/${businessId}/interview`} className="button secondary small-button">Fill {gaps} gap{gaps === 1 ? "" : "s"}</Link>}
      </div>

      <section className="hero compact">
        <div className="ring lg" role="img" aria-label={`${cov.covered} of ${cov.total} situations have a rule`} style={{ ["--pct" as string]: `${pct}%` }}>
          <span>{cov.covered}/{cov.total}</span>
        </div>
        <div className="hero-body">
          <div className="row" style={{ gap: 8 }}>
            {data.live ? <span className="chip chip-ok">Live · version {data.live.version}</span> : <span className="chip chip-warn">Not published</span>}
            <span className="tiny hero-muted">
              {data.live ? `Published${liveDate ? ` ${liveDate}` : ""}` : `${agent[0]!.toUpperCase()}${agent.slice(1)} uses the draft in test chats only`}
              {cov.skipped ? ` · ${cov.skipped} handed to you` : ""}
            </span>
          </div>
          <strong className="hero-title">
            {pending > 0 ? `${pending} rule${pending === 1 ? "" : "s"} waiting for review` : data.changed ? (data.live ? "Changes waiting to go live" : "Ready to publish") : "Everything is live"}
          </strong>
          <span className="hero-muted">
            {pending > 0
              ? `Approve, edit or reject each one, then publish ${data.live ? `version ${nextVersion}` : "them"}.`
              : data.changed
                ? data.live ? `Customers still get version ${data.live.version} until you publish.` : `Publish so ${agent} uses these rules with real customers.`
                : "No changes since the last publish."}
          </span>
        </div>
        <PublishBar businessId={businessId} pendingCount={pending} approvedCount={approved} readOnly={readOnly} hasDraftChanges={data.changed} nextVersion={nextVersion} />
      </section>

      {bySituation.map(({ s, cards }) => (
        <section key={s.key} className="card rule-group" aria-labelledby={`h-${s.key}`}>
          <div className="card-head">
            <h2 id={`h-${s.key}`}>{s.situation}</h2>
            {data.draft.coverage[s.key] && <span className={`chip chip-${data.draft.coverage[s.key]!.status}`}>{COVERAGE_LABEL[data.draft.coverage[s.key]!.status] ?? data.draft.coverage[s.key]!.status}</span>}
          </div>
          {cards.length ? (
            <ul className="rule-cards">{cards.map((c) => <ReviewCard key={c.id} businessId={businessId} card={view(c)} readOnly={readOnly} />)}</ul>
          ) : (
            <p className="small muted">{data.draft.coverage[s.key]?.status === "skipped" ? `You chose to handle these chats yourself. ${agent[0]!.toUpperCase()}${agent.slice(1)} hands them to you.` : `No rule yet. ${agent[0]!.toUpperCase()}${agent.slice(1)} hands these chats to you.`}</p>
          )}
        </section>
      ))}

      {other.length > 0 && (
        <section className="card rule-group">
          <div className="card-head"><h2>Other rules from your documents</h2></div>
          <ul className="rule-cards">{other.map((c) => <ReviewCard key={c.id} businessId={businessId} card={{ ...view(c), source: `${c.title} · ${sourceLabel(c)}` }} readOnly={readOnly} />)}</ul>
        </section>
      )}

      <div className="card-grid">
        <section className="card">
          <div className="card-head">
            <h2>FAQs from your documents</h2>
            <span className="tiny muted">{data.draft.faqs.length}</span>
          </div>
          <FaqList businessId={businessId} faqs={data.draft.faqs} readOnly={readOnly} />
        </section>
        <section className="card">
          <h2>Tone of voice</h2>
          <ToneEditor businessId={businessId} agent={agent} tone={data.draft.tone ?? ""} readOnly={readOnly} />
        </section>
      </div>
    </main>
  );
}

const COVERAGE_LABEL: Record<string, string> = { covered: "Covered", partial: "To confirm", missing: "Missing", skipped: "Handed to you" };

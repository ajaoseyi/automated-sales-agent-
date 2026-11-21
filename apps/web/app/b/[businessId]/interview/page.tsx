import { coverageCounts } from "@sa/db";
import { loadDraftProfile } from "@/lib/profile";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { InterviewChat } from "./InterviewChat";

export const dynamic = "force-dynamic";

/** Quick chat that fills in the situations nothing else covers yet. */
export default async function InterviewPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { role } = await requireMember(businessId);

  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "identity"]).where("id", "=", businessId).executeTakeFirstOrThrow();
    const session =
      (await trx.selectFrom("interview_sessions").selectAll().where("business_id", "=", businessId).where("status", "=", "active").executeTakeFirst()) ??
      (await trx.selectFrom("interview_sessions").selectAll().where("business_id", "=", businessId).orderBy("created_at", "desc").executeTakeFirst());
    const messages = session
      ? await trx.selectFrom("interview_messages").select(["id", "role", "text", "situation_key"]).where("session_id", "=", session.id).orderBy("created_at").execute()
      : [];
    const draft = await loadDraftProfile(trx);
    return { business, session, messages, draft };
  });

  const names = new Map(data.draft.situations.map((s) => [s.key, s.situation]));
  const s = data.session;
  const asked = s ? new Set(data.messages.filter((m) => m.situation_key).map((m) => m.situation_key!)) : new Set<string>();
  const total = s ? asked.size + s.queue.length : 0;
  const done = s ? Math.max(0, asked.size - (s.current_situation ? 1 : 0)) : 0;
  const cov = coverageCounts(data.draft.coverage);

  const identity = (data.business.identity ?? {}) as Record<string, unknown>;
  const agent = typeof identity.agent_name === "string" && identity.agent_name.trim() ? identity.agent_name.trim() : "Your agent";
  // Sidebar: situations asked so far (in order), the current one, then the queue.
  const order: string[] = [];
  data.messages.forEach((m) => m.situation_key && !order.includes(m.situation_key) && order.push(m.situation_key));
  if (s?.current_situation && !order.includes(s.current_situation)) order.push(s.current_situation);
  (s?.queue ?? []).forEach((k) => !order.includes(k) && order.push(k));
  const items = order.map((k) => ({ key: k, name: names.get(k) ?? k, state: s?.status === "active" && k === s.current_situation ? "current" : asked.has(k) ? "done" : "todo" }));

  return (
    <div className="setup">
      <nav aria-label="Situations to cover" className="setup-side" style={{ gap: 12, maxWidth: 300 }}>
        <div className="stack-sm">
          <p className="eyebrow" style={{ margin: 0 }}>Missing situations</p>
          {total > 0 ? (
            <>
              <div className="row" style={{ gap: 8, alignItems: "baseline" }}><strong className="big-count">{done}<small> / {total}</small></strong><span className="small muted">answered</span></div>
              <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Interview progress"><span style={{ width: `${(done / total) * 100}%` }} /></div>
            </>
          ) : (
            <div className="row" style={{ gap: 8, alignItems: "baseline" }}><strong className="big-count">{cov.missing + cov.partial}</strong><span className="small muted">without a rule</span></div>
          )}
        </div>
        {items.length > 0 && (
          <ol className="sit-list">
            {items.map((it, i) => (
              <li key={it.key} className={it.state} aria-current={it.state === "current" ? "step" : undefined}>
                <span className="mini-dot" aria-hidden>{it.state === "done" ? "✓" : it.state === "current" ? i + 1 : ""}</span>
                <span>{it.name}</span>
              </li>
            ))}
          </ol>
        )}
        <div className="note">
          <strong>Answer in your own words</strong>
          <span>{agent} turns each answer into a rule. You check every rule before it goes live.</span>
        </div>
      </nav>
      <main className="setup-main">
        <div className="page-head">
          <p className="eyebrow brand">Fill the gaps</p>
          <h1>Teach {agent} what to do</h1>
          <p>One question per situation. Skip anything that doesn&apos;t apply. Chats about skipped situations get handed to you.</p>
        </div>
        <InterviewChat
          businessId={businessId}
          agent={agent}
          sessionId={s?.id ?? null}
          status={s ? (s.status as "active" | "completed" | "abandoned") : "none"}
          messages={data.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, situation: m.situation_key }))}
          current={s?.current_situation ? names.get(s.current_situation) ?? null : null}
          done={done}
          total={total}
          missingNow={cov.missing + cov.partial}
          lastError={s?.last_error ?? null}
          readOnly={!canEdit(role)}
        />
      </main>
    </div>
  );
}

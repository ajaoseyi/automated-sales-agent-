import Link from "next/link";
import { doneCount, firstOpenStep, getProgress, STEPS, TOTAL_REQUIRED } from "@/lib/onboarding";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { ArrowRight, LinkIcon } from "@/components/icons";
import { TestLinks } from "./TestLinks";

export const dynamic = "force-dynamic";

const shortDate = (d: unknown) => new Date(d as string).toLocaleDateString("en-NG", { day: "numeric", month: "short" });

export default async function BusinessOverview({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ onboarded?: string }>;
}) {
  const { businessId } = await params;
  const { onboarded } = await searchParams;
  const { role } = await requireMember(businessId);

  // Every query below runs under RLS for this user + business; no business_id filter needed.
  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "category", "about", "identity"]).where("id", "=", businessId).executeTakeFirstOrThrow();
    // businesses and memberships are also readable for the user's OTHER businesses (to list them), so filter by id.
    const count = async (t: "conversations" | "memberships") =>
      Number((await trx.selectFrom(t).where("business_id", "=", businessId).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
    const liveTools = Number(
      (await trx
        .selectFrom("mcp_tools")
        .innerJoin("mcp_connections", "mcp_connections.id", "mcp_tools.connection_id")
        .where("mcp_connections.status", "=", "active")
        .where("mcp_tools.enabled", "=", true)
        .where("mcp_tools.read_only", "=", true)
        .whereRef("mcp_tools.approved_hash", "=", "mcp_tools.definition_hash")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .executeTakeFirstOrThrow()).n,
    );
    const links = await trx
      .selectFrom("sandbox_links")
      .select(["id", "label", "created_at"])
      .where("business_id", "=", businessId)
      .where("revoked_at", "is", null)
      .orderBy("created_at", "desc")
      .limit(10)
      .execute();
    const channel = await trx
      .selectFrom("channel_accounts")
      .select(["display_number", "mode"])
      .where("business_id", "=", businessId)
      .where("status", "=", "active")
      .orderBy("created_at")
      .executeTakeFirst();
    const live = await trx.selectFrom("profile_versions").select(["version", "approved_at"]).where("business_id", "=", businessId).where("status", "=", "approved").executeTakeFirst();
    return { business, progress: await getProgress(trx, businessId), conversations: await count("conversations"), team: await count("memberships"), liveTools, links, channel, live };
  });
  const p = data.progress;
  const done = doneCount(p);
  const setup = `/b/${businessId}/onboarding`;
  const identity = (data.business.identity ?? {}) as Record<string, unknown>;
  const agent = typeof identity.agent_name === "string" && identity.agent_name.trim() ? identity.agent_name.trim() : "Your agent";
  const next = firstOpenStep(p);
  const nextLabel = STEPS.find((s) => s.key === next)!.label;
  const remaining = TOTAL_REQUIRED - done;
  const steps = STEPS.filter((s) => s.key !== "review") as { key: Exclude<(typeof STEPS)[number]["key"], "review">; label: string }[];
  const covPct = p.coverage.total ? Math.round((p.coverage.covered / p.coverage.total) * 100) : 0;
  const editor = canEdit(role);

  return (
    <main className="shell">
      {onboarded && <p className="notice ok" role="status"><strong>Setup complete.</strong>&nbsp;{agent} now has what it needs to start.</p>}

      {!p.completedAt ? (
        <section className="hero">
          <div className="hero-body">
            <p className="eyebrow">Setup · {done} of {TOTAL_REQUIRED} done</p>
            <h1>
              {done === 0 ? `Let's get ${agent} ready to sell.` : remaining > 0 ? `${remaining === 1 ? "One step" : `${spell(remaining)} steps`} until ${agent} can start selling.` : `${agent} is ready. Finish setup to go live.`}
            </h1>
            <div className="seg-bar" role="progressbar" aria-valuemin={0} aria-valuemax={TOTAL_REQUIRED} aria-valuenow={done} aria-label="Setup progress">
              {steps.map((s) => <span key={s.key} className={p.done[s.key] ? "done" : s.key === next ? "current" : ""} />)}
            </div>
            <div className="hero-actions">
              <Link href={`${setup}/${next}`} className="button accent">{done === 0 ? "Start setup" : `Continue: ${nextLabel}`}<ArrowRight /></Link>
              <Link href={`${setup}/review`} className="button secondary">See all steps</Link>
            </div>
          </div>
          <div className="hero-panel">
            <div className="agent-row">
              <span className="agent-mark" aria-hidden>{agent.slice(0, 1).toUpperCase()}</span>
              <div><strong>{agent}</strong><span className="tiny muted">Your sales agent</span></div>
              <span className="chip chip-warn">Draft</span>
            </div>
            <ul className="mini-steps">
              {steps.map((s, i) => {
                const st = p.done[s.key] ? "done" : s.key === next ? "current" : "todo";
                return (
                  <li key={s.key} className={st}>
                    <span className="mini-dot" aria-hidden>{st === "done" ? "✓" : i + 1}</span>
                    <Link href={`${setup}/${s.key}`}>{s.label}<span className="sr-only">{st === "done" ? " (done)" : st === "current" ? " (next)" : ""}</span></Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      ) : (
        <section className="hero">
          <div className="hero-body">
            <p className="eyebrow">{data.channel ? <><span className="live-dot" aria-hidden />Live on WhatsApp</> : "Setup complete"}</p>
            <h1>{data.channel ? `${agent} is answering your customers.` : `${agent} is ready to sell.`}</h1>
            <p>
              {data.conversations === 0
                ? data.channel ? "No conversations yet. They'll show up here as customers message you." : "Try a test chat, then connect WhatsApp so customers can reach it."
                : `${data.conversations} conversation${data.conversations === 1 ? "" : "s"} so far.`}
            </p>
            <div className="hero-actions">
              <Link href={`/b/${businessId}/review`} className="button accent">Review rules<ArrowRight /></Link>
              <Link href={`/b/${businessId}/connections`} className="button secondary">Connections</Link>
            </div>
          </div>
          <div className="hero-panel">
            <div className="agent-row">
              <span className="agent-mark" aria-hidden>{agent.slice(0, 1).toUpperCase()}</span>
              <div><strong>{agent}</strong><span className="tiny muted">Your sales agent</span></div>
              <span className={`chip ${data.channel ? "chip-ok" : "chip-info"}`}>{data.channel ? "Live" : "Ready"}</span>
            </div>
            <ul className="kv">
              <li><span>WhatsApp</span><span className={data.channel?.display_number ? "mono" : "muted"}>{data.channel?.display_number ?? (data.channel ? "Connected" : "Not connected")}</span></li>
              <li><span>Rules</span><span>{data.live ? `Version ${data.live.version}${data.live.approved_at ? ` · ${shortDate(data.live.approved_at)}` : ""}` : "Not published"}</span></li>
              <li><span>Team</span><span>{data.team} member{data.team === 1 ? "" : "s"}</span></li>
            </ul>
          </div>
        </section>
      )}

      <div className="card-grid">
        <section className="card" id="try">
          <h2>Try your agent</h2>
          <p className="small muted">Chat with {agent === "Your agent" ? "your agent" : agent} the way a customer would: prices, delivery, discounts, ordering. Test links are private; turn them off any time.</p>
          <TestLinks
            businessId={businessId}
            readOnly={!editor}
            links={data.links.map((l) => ({ id: l.id, label: l.label, created: shortDate(l.created_at) }))}
          />
        </section>

        <section className="card">
          <h2>Agent rules</h2>
          <div className="ring-row">
            <div className="ring" role="img" aria-label={`${p.coverage.covered} of ${p.coverage.total} situations covered`} style={{ ["--pct" as string]: `${covPct}%` }}>
              <span>{p.coverage.covered}/{p.coverage.total}</span>
            </div>
            <div className="stack-sm">
              {data.live ? <span className="chip chip-ok" style={{ alignSelf: "flex-start" }}>Version {data.live.version} live</span> : <span className="chip chip-warn" style={{ alignSelf: "flex-start" }}>Not published</span>}
              <p className="small muted">Situations {agent === "Your agent" ? "your agent" : agent} knows how to handle. The rest get handed to you.</p>
            </div>
          </div>
          <div className="row push">
            {p.coverage.missing + p.coverage.partial > 0 && <Link href={`/b/${businessId}/interview`} className="button secondary small-button" style={{ flex: 1 }}>Fill gaps</Link>}
            <Link href={`/b/${businessId}/review`} className="button small-button" style={{ flex: 1 }}>Review &amp; publish</Link>
          </div>
        </section>

        <section className="card">
          <h2>Live lookups</h2>
          <p className="small muted">Connect your stock or order system so {agent === "Your agent" ? "your agent" : agent} checks real availability before promising.</p>
          {data.liveTools === 0 ? (
            <div className="dashed-note"><LinkIcon />No systems connected yet</div>
          ) : (
            <div className="notice ok"><LinkIcon /><span>{data.liveTools} lookup{data.liveTools === 1 ? "" : "s"} switched on</span></div>
          )}
          <Link href={`/b/${businessId}/connections`} className="button secondary small-button push">{data.liveTools === 0 ? "Connect a system" : "Manage connections"}</Link>
        </section>
      </div>

      <section className="stack">
        <div className="row between">
          <h2 style={{ fontSize: 24 }}>At a glance</h2>
          {p.completedAt && <Link href={`${setup}/basics`} className="small" style={{ fontWeight: 600 }}>{editor ? "Edit business profile" : "View business profile"}</Link>}
        </div>
        <div className="stats">
          <Link className="stat" href={`${setup}/products`}><strong>{p.counts.products}</strong><span>Products</span></Link>
          <Link className="stat" href={`${setup}/delivery`}><strong>{p.counts.zones}</strong><span>Delivery areas</span></Link>
          <Link className="stat" href={`${setup}/protocols`}><strong>{p.counts.documents}</strong><span>Documents</span></Link>
          <div className="stat"><strong>{data.conversations}</strong><span>Conversations</span></div>
          <div className="stat"><strong>{data.team}</strong><span>Team members</span></div>
        </div>
      </section>
    </main>
  );
}

const spell = (n: number) => ["Zero", "One", "Two", "Three", "Four", "Five"][n] ?? String(n);

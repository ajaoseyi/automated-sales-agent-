import Link from "next/link";
import { doneCount, firstOpenStep, getProgress, TOTAL_REQUIRED } from "@/lib/onboarding";
import { canEdit, requireMember, tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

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
    const business = await trx.selectFrom("businesses").select(["name", "category", "about"]).where("id", "=", businessId).executeTakeFirstOrThrow();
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
    return { business, progress: await getProgress(trx, businessId), conversations: await count("conversations"), team: await count("memberships"), liveTools };
  });
  const p = data.progress;
  const done = doneCount(p);
  const setup = `/b/${businessId}/onboarding`;

  return (
    <main className="container">
      <p className="crumbs"><Link href="/dashboard">← All businesses</Link></p>
      {onboarded && <p className="notice" role="status">Setup complete. Your sales agent now has what it needs to start.</p>}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h1>{data.business.name}</h1>
          <span className="badge">{role.replace("_", " ")}</span>
        </div>
        <p className="muted">{data.business.category}</p>
        {data.business.about && <p>{data.business.about}</p>}
      </div>

      {!p.completedAt ? (
        <div className="card setup-card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div>
              <h2>Set up your sales agent</h2>
              <p className="muted small">{done} of {TOTAL_REQUIRED} steps done</p>
            </div>
            <Link href={`${setup}/${firstOpenStep(p)}`} className="button">{done === 0 ? "Start setup" : "Continue setup"}</Link>
          </div>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={TOTAL_REQUIRED} aria-valuenow={done} aria-label="Setup progress">
            <span style={{ width: `${(done / TOTAL_REQUIRED) * 100}%` }} />
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>At a glance</h2>
          {p.completedAt && <Link href={`${setup}/basics`} className="small">{canEdit(role) ? "Edit business profile" : "View business profile"}</Link>}
        </div>
        <div className="stats">
          <Link className="stat" href={`${setup}/products`}><strong>{p.counts.products}</strong>products</Link>
          <Link className="stat" href={`${setup}/delivery`}><strong>{p.counts.zones}</strong>delivery areas</Link>
          <Link className="stat" href={`${setup}/protocols`}><strong>{p.counts.answers}</strong>situations answered</Link>
          <Link className="stat" href={`${setup}/protocols`}><strong>{p.counts.documents}</strong>documents</Link>
          <div className="stat"><strong>{data.conversations}</strong>conversations</div>
          <div className="stat"><strong>{data.team}</strong>team members</div>
          <Link className="stat" href={`/b/${businessId}/connections`}><strong>{data.liveTools}</strong>live lookups</Link>
        </div>
      </div>
    </main>
  );
}

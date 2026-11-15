import Link from "next/link";
import { requireMember, tenant } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function BusinessOverview({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { role } = await requireMember(businessId);

  // Every query below runs under RLS for this user + business; no business_id filter needed.
  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "category", "about"]).executeTakeFirstOrThrow();
    const count = async (t: "products" | "delivery_zones" | "conversations" | "documents" | "memberships") =>
      Number((await trx.selectFrom(t).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
    return {
      business,
      products: await count("products"),
      zones: await count("delivery_zones"),
      conversations: await count("conversations"),
      documents: await count("documents"),
      team: await count("memberships"),
    };
  });

  return (
    <main className="container">
      <p><Link href="/dashboard">← All businesses</Link></p>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h1>{data.business.name}</h1>
          <span className="badge">{role.replace("_", " ")}</span>
        </div>
        <p className="muted">{data.business.category}</p>
        {data.business.about && <p>{data.business.about}</p>}
      </div>
      <div className="card">
        <h2>At a glance</h2>
        <div className="stats">
          <div className="stat"><strong>{data.products}</strong>products</div>
          <div className="stat"><strong>{data.zones}</strong>delivery zones</div>
          <div className="stat"><strong>{data.documents}</strong>documents</div>
          <div className="stat"><strong>{data.conversations}</strong>conversations</div>
          <div className="stat"><strong>{data.team}</strong>team members</div>
        </div>
        <p className="muted" style={{ marginTop: 16 }}>Profile form, uploads and the readiness score arrive in Milestones 2–4.</p>
      </div>
    </main>
  );
}

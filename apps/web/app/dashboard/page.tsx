import Link from "next/link";
import { asUser, requireUser } from "@/lib/session";
import { createBusinessAction } from "./actions";
import { TopBar } from "@/components/TopBar";
import { ArrowRight } from "@/components/icons";
import { CategoryField } from "./CategoryField";
import { WebsiteStart } from "./WebsiteStart";
import { BRAND } from "@/lib/brand";

export const dynamic = "force-dynamic";

const STEP_NAMES = ["Business", "Products", "Delivery", "Protocols", "Handoff", "Review"];

export default async function Dashboard() {
  const user = await requireUser();
  // RLS: lists only businesses this user is a member of.
  const businesses = await asUser((trx) =>
    trx.selectFrom("businesses")
      .innerJoin("memberships", "memberships.business_id", "businesses.id")
      .select(["businesses.id", "businesses.name", "businesses.category", "memberships.role"])
      .where("memberships.user_id", "=", user.id)
      .orderBy("businesses.name")
      .execute(),
  );
  const first = businesses.length === 0;

  const form = (
    <form action={createBusinessAction} className="card">
      <div className="card-head">
        <div>
          <h2>{first ? "Create your business" : "Add a business"}</h2>
          <p>You can add more businesses later and invite your team.</p>
        </div>
      </div>
      <WebsiteStart />
      <div className="field">
        <label htmlFor="name">Business name <span className="req" aria-hidden>*</span></label>
        <input id="name" name="name" required minLength={2} maxLength={120} />
      </div>
      <CategoryField />
      <button type="submit">Create business<ArrowRight /></button>
    </form>
  );

  return (
    <>
      <TopBar email={user.email} />
      <main className="shell narrow">
        {first ? (
          <div className="side-by-side">
            <section className="welcome">
              <p className="eyebrow">Welcome to {BRAND}</p>
              <div className="stack">
                <h1>Let&apos;s set up your first sales agent.</h1>
                <p>Six short steps: your business, products, delivery, how you handle tricky chats, and who to call when a human is needed. About 15 minutes.</p>
              </div>
              <ol className="step-pills">
                {STEP_NAMES.map((s, i) => <li key={s}><span>{i + 1}</span>{s}</li>)}
              </ol>
            </section>
            {form}
          </div>
        ) : (
          <>
            <div className="page-head">
              <h1>Your businesses</h1>
              <p>Pick a business to see how its sales agent is doing.</p>
            </div>
            <div className="side-by-side">
              <section className="card" style={{ flex: "999 1 min(420px, 100%)" }}>
                <ul className="plain biz-list">
                  {businesses.map((b) => (
                    <li key={b.id}>
                      <Link href={`/b/${b.id}`} className="biz">
                        <span className="biz-initial" aria-hidden>{b.name.slice(0, 1).toUpperCase()}</span>
                        <span className="stack-sm" style={{ gap: 0 }}>
                          <span>{b.name}</span>
                          {b.category && <span className="tiny muted" style={{ fontWeight: 400 }}>{b.category}</span>}
                        </span>
                      </Link>
                      <span className="chip chip-info">{b.role.replace("_", " ")}</span>
                    </li>
                  ))}
                </ul>
              </section>
              {form}
            </div>
          </>
        )}
      </main>
    </>
  );
}

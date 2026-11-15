import Link from "next/link";
import { asUser, requireUser } from "@/lib/session";
import { createBusinessAction } from "./actions";
import { SignOut } from "./SignOut";

export const dynamic = "force-dynamic";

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

  return (
    <>
      <header className="topbar">
        <strong>Sales Agent</strong>
        <div className="row"><span className="muted">{user.email}</span><SignOut /></div>
      </header>
      <main className="container">
        <div className="card">
          <h1>Your businesses</h1>
          {businesses.length === 0 ? (
            <p className="muted">You're not a member of any business yet. Create one below.</p>
          ) : (
            <ul className="plain">
              {businesses.map((b) => (
                <li key={b.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span><Link href={`/b/${b.id}`}>{b.name}</Link> <span className="muted">{b.category}</span></span>
                  <span className="badge">{b.role.replace("_", " ")}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card">
          <h2>Create a business</h2>
          <form action={createBusinessAction} className="stack">
            <div><label htmlFor="name">Business name</label><input id="name" name="name" required minLength={2} maxLength={120} /></div>
            <div><label htmlFor="category">Category</label><input id="category" name="category" placeholder="e.g. Fashion & accessories" /></div>
            <button type="submit">Create business</button>
          </form>
        </div>
      </main>
    </>
  );
}

import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { withTenant, withUser, type MemberRole, type Tx } from "@sa/db";
import { getAuth } from "./auth";
import { getDb } from "./db";
import { DbUnavailableError, isDbUnreachable } from "./db-errors";

export async function getUser() {
  const h = await headers();
  try {
    const session = await getAuth().api.getSession({ headers: h });
    return session?.user ?? null;
  } catch (e) {
    // Every signed-in page hits the DB here first, so this is the one place to
    // turn "Postgres unreachable" into an error the boundary can render.
    if (isDbUnreachable(e)) throw new DbUnavailableError();
    throw e;
  }
}

export async function requireUser() {
  const user = await getUser();
  if (!user) redirect("/login");
  return user;
}

/**
 * Resolve the signed-in user's role in a business. RLS is the real guard;
 * this only lets the UI 404 cleanly and hide controls by role.
 */
export async function requireMember(businessId: string) {
  const user = await requireUser();
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) notFound();
  const m = await withTenant(getDb(), { userId: user.id, businessId }, (trx) =>
    trx.selectFrom("memberships").select("role").where("business_id", "=", businessId).where("user_id", "=", user.id).executeTakeFirst(),
  );
  if (!m) notFound();
  return { user, role: m.role as MemberRole };
}

export const canEdit = (role: MemberRole) => role === "owner" || role === "admin";

/**
 * For mutations. RLS is still the real guard, but an UPDATE that RLS filters out
 * just affects 0 rows silently; this turns that into a clear "not allowed".
 */
export async function requireEditor(businessId: string) {
  const m = await requireMember(businessId);
  if (!canEdit(m.role)) throw new NotAllowedError();
  return m;
}

export class NotAllowedError extends Error {
  constructor() {
    super("Only the owner or an admin can change this.");
  }
}

/** Run DB work as the signed-in user inside one business (RLS applies). */
export async function tenant<T>(businessId: string, fn: (trx: Tx) => Promise<T>) {
  const { user } = await requireMember(businessId);
  return withTenant(getDb(), { userId: user.id, businessId }, fn);
}

export async function asUser<T>(fn: (trx: Tx, userId: string) => Promise<T>) {
  const user = await requireUser();
  return withUser(getDb(), { userId: user.id }, (trx) => fn(trx, user.id));
}

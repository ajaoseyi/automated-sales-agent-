import pg from "pg";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import type { DB } from "./types.js";

// bigint (int8) -> string is pg's default; keep it (kobo amounts parsed explicitly).
// numeric -> string likewise.

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;

export interface TenantContext {
  /** Better Auth user id of the signed-in dashboard user. */
  userId: string;
  /** Business the request is scoped to. */
  businessId: string;
}

export interface SystemContext {
  /** Business the job / channel message belongs to. */
  businessId: string;
}

export interface UserContext {
  /** Signed-in user with no business selected yet (e.g. business switcher, create business). */
  userId: string;
}

export function createDb(connectionString: string, opts: { max?: number } = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 10,
    idleTimeoutMillis: 30_000,
    application_name: "sales-agent",
  });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

async function applyContext(trx: Tx, actor: "user" | "system", userId: string | null, businessId: string | null) {
  // set_config(..., true) == SET LOCAL: scoped to this transaction only, and
  // parameterised (no string interpolation into SQL).
  await sql`select
      set_config('app.actor', ${actor}, true),
      set_config('app.user_id', ${userId ?? ""}, true),
      set_config('app.business_id', ${businessId ?? ""}, true)`.execute(trx);
}

/** Run `fn` in a transaction as a dashboard user acting inside one business. RLS checks membership. */
export function withTenant<T>(db: Db, ctx: TenantContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
  assertUuid(ctx.businessId);
  return db.transaction().execute(async (trx) => {
    await applyContext(trx, "user", ctx.userId, ctx.businessId);
    return fn(trx);
  });
}

/** Run `fn` as a signed-in user with no business selected (list own businesses, create one). */
export function withUser<T>(db: Db, ctx: UserContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await applyContext(trx, "user", ctx.userId, null);
    return fn(trx);
  });
}

/**
 * Run `fn` as the system actor scoped to one business. ONLY for server-side
 * code paths: pg-boss jobs and the channel router. Never derive businessId from
 * unauthenticated input without resolving it first (e.g. via a sandbox token).
 * RLS still blocks writes to sensitive tables (prices, limits, bank, team).
 */
export function withSystem<T>(db: Db, ctx: SystemContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
  assertUuid(ctx.businessId);
  return db.transaction().execute(async (trx) => {
    await applyContext(trx, "system", null, ctx.businessId);
    return fn(trx);
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function assertUuid(v: string) {
  if (!UUID_RE.test(v)) throw new Error("invalid business id");
}

export { sql };

import { createHash, randomBytes } from "node:crypto";
import { sql, withUser, type Db, type Tx } from "./client";

/** Default escalation rules every business starts with (each toggleable). */
export const DEFAULT_ESCALATION_RULES = [
  { key: "asks_for_human", description: "The customer asks for a human", trigger_type: "intent" },
  { key: "angry_customer", description: "The customer is clearly angry", trigger_type: "intent" },
  { key: "refund_damage_complaint", description: "Refund, damaged item or complaint", trigger_type: "intent" },
  { key: "order_above_threshold", description: "An order above the approval threshold", trigger_type: "threshold" },
  { key: "discount_above_limit", description: "A discount above the limit, after one counter-offer", trigger_type: "tool" },
  { key: "not_covered", description: "A question the profile doesn't cover", trigger_type: "coverage" },
  { key: "bulk_wholesale", description: "Bulk or wholesale requests", trigger_type: "intent" },
  { key: "legal_medical", description: "Legal or medical questions", trigger_type: "intent" },
] as const;

export type EscalationRuleKey = (typeof DEFAULT_ESCALATION_RULES)[number]["key"];

/** Create a business owned by `userId`, with limits row and default escalation rules. */
export async function createBusiness(db: Db, userId: string, input: { name: string; category?: string }): Promise<string> {
  return withUser(db, { userId }, async (trx) => {
    const { rows } = await sql<{ id: string }>`select app.create_business(${input.name}, ${input.category ?? null}) as id`.execute(trx);
    const businessId = rows[0]!.id;
    // create_business set app.business_id for the rest of this transaction.
    await insertDefaultRules(trx, businessId);
    return businessId;
  });
}

export async function insertDefaultRules(trx: Tx, businessId: string) {
  await trx
    .insertInto("escalation_rules")
    .values(DEFAULT_ESCALATION_RULES.map((r) => ({ ...r, business_id: businessId, source: "default" as const })))
    .onConflict((oc) => oc.columns(["business_id", "key"]).doNothing())
    .execute();
}

/** Sandbox demo links: the raw token lives only in the URL; the DB stores its sha256. */
export function newSandboxToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashSandboxToken(token) };
}

export function hashSandboxToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Resolve a sandbox token to its business id (null if unknown or revoked). */
export async function resolveSandboxToken(db: Db, token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const { rows } = await sql<{ id: string | null }>`select app.resolve_sandbox_token(${hashSandboxToken(token)}) as id`.execute(db);
  return rows[0]?.id ?? null;
}

/** Remove a member: deletes the membership and all their sessions (enforced in the DB function). */
export async function removeMember(trx: Tx, businessId: string, targetUserId: string) {
  await sql`select app.remove_member(${businessId}::uuid, ${targetUserId})`.execute(trx);
}

export const naira = (n: number) => Math.round(n * 100); // naira -> kobo
export const kobo = (k: number | string | bigint) => Number(k); // db string -> number
export const formatNaira = (k: number | string) => `₦${(Number(k) / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/** Business that owns an order (for the public mock-payment page), or null. */
export async function resolveOrder(db: Db, orderId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const { rows } = await sql<{ id: string | null }>`select app.resolve_order(${orderId}::uuid) as id`.execute(db);
  return rows[0]?.id ?? null;
}

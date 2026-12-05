"use server";
import { headers } from "next/headers";
import { z } from "zod";
import { sql, type PushLevel } from "@sa/db";
import { asUser } from "./session";

/**
 * This browser's Web Push subscription, per signed-in user. Rows are private
 * to their user (RLS); the worker reads them for the businesses the user
 * belongs to.
 */

const Level = z.enum(["handoffs", "mine", "all"]);
const Sub = z.object({
  endpoint: z.string().url().startsWith("https://").max(2048),
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/),
  auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
  level: Level.optional(),
});

export async function savePushSubscription(input: { endpoint: string; p256dh: string; auth: string; level?: PushLevel }): Promise<{ ok?: boolean; level?: PushLevel; error?: string }> {
  const parsed = Sub.safeParse(input);
  if (!parsed.success) return { error: "This browser gave an invalid push subscription." };
  const s = parsed.data;
  const ua = ((await headers()).get("user-agent") ?? "").slice(0, 300);
  const row = await asUser(async (trx, userId) => {
    await sql`select app.claim_push_endpoint(${s.endpoint})`.execute(trx);
    return trx
      .insertInto("push_subscriptions")
      .values({ user_id: userId, endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, user_agent: ua, ...(s.level ? { level: s.level } : {}) })
      .onConflict((oc) => oc.column("endpoint").doUpdateSet({ p256dh: s.p256dh, auth: s.auth, user_agent: ua, failures: 0, ...(s.level ? { level: s.level } : {}) }))
      .returning("level")
      .executeTakeFirstOrThrow();
  });
  return { ok: true, level: row.level };
}

/** This device's setting, or null when the server doesn't know the subscription (re-save it). */
export async function getPushLevel(endpoint: string): Promise<PushLevel | null> {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return null;
  const row = await asUser((trx) => trx.selectFrom("push_subscriptions").select("level").where("endpoint", "=", endpoint).executeTakeFirst());
  return row?.level ?? null;
}

export async function setPushLevel(endpoint: string, level: PushLevel): Promise<{ ok?: boolean; error?: string }> {
  const l = Level.safeParse(level);
  if (!l.success || typeof endpoint !== "string") return { error: "Unknown setting." };
  const res = await asUser((trx) => trx.updateTable("push_subscriptions").set({ level: l.data }).where("endpoint", "=", endpoint).executeTakeFirst());
  return Number(res.numUpdatedRows ?? 0) ? { ok: true } : { error: "Alerts aren't on for this device. Turn them on again." };
}

export async function removePushSubscription(endpoint: string): Promise<{ ok: boolean }> {
  if (typeof endpoint !== "string") return { ok: false };
  await asUser((trx) => trx.deleteFrom("push_subscriptions").where("endpoint", "=", endpoint).execute());
  return { ok: true };
}

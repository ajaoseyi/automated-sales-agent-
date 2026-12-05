import { sql, type PushLevel, type Tx } from "@sa/db";
import { sendPush, vapidFromEnv, type PushMessage } from "./webpush";

type TxRunner = <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>;

/**
 * What kind of event a push is about.
 *  - "handoff": a chat needs a person (handoff, 12-hour reminder, AI took it back).
 *    Every member's devices get it, whatever their setting.
 *  - "message": a customer wrote in a chat a person is handling. Devices set to
 *    "all" get it; "mine" only when that user is handling the chat.
 */
export type PushKind = "handoff" | "message";

export function wantsPush(level: PushLevel, kind: PushKind, involved: boolean): boolean {
  if (kind === "handoff") return true;
  return level === "all" || (level === "mine" && involved);
}

/** Users "handling" a chat: its assignee and anyone who has replied in it. */
export async function involvedUsers(trx: Tx, conversationId: string): Promise<Set<string>> {
  const rows = await trx
    .selectFrom("messages")
    .select("sender_user_id")
    .distinct()
    .where("conversation_id", "=", conversationId)
    .where("sender_user_id", "is not", null)
    .execute();
  const c = await trx.selectFrom("conversations").select("assigned_to").where("id", "=", conversationId).executeTakeFirst();
  return new Set([...rows.map((r) => r.sender_user_id!), ...(c?.assigned_to ? [c.assigned_to] : [])]);
}

/**
 * Push to the devices of this business's members that want this kind of
 * event. Subscriptions the browser dropped are removed. Returns how many
 * devices accepted it. Never throws: push is a best-effort extra channel.
 */
export async function pushToMembers(tx: TxRunner, businessId: string, conversationId: string, kind: PushKind, message: PushMessage): Promise<number> {
  const keys = vapidFromEnv();
  if (!keys) return 0;
  try {
    const { subs, involved } = await tx(async (trx) => {
      const subs = await trx
        .selectFrom("push_subscriptions as p")
        .innerJoin("memberships as m", (j) => j.onRef("m.user_id", "=", "p.user_id").on("m.business_id", "=", businessId))
        .select(["p.id", "p.user_id", "p.endpoint", "p.p256dh", "p.auth", "p.level"])
        .execute();
      return { subs, involved: kind === "message" ? await involvedUsers(trx, conversationId) : new Set<string>() };
    });
    const targets = subs.filter((s) => wantsPush(s.level, kind, involved.has(s.user_id)));
    if (!targets.length) return 0;
    const results = await Promise.all(targets.map(async (s) => ({ s, r: await sendPush(s, message, keys) })));
    const ok = results.filter((x) => x.r.ok).map((x) => x.s.id);
    const gone = results.filter((x) => !x.r.ok && x.r.gone).map((x) => x.s.id);
    const failed = results.filter((x) => !x.r.ok && !x.r.gone);
    for (const f of failed) if (!f.r.ok) console.warn(`[push] ${new URL(f.s.endpoint).host}: ${f.r.status} ${f.r.error}`);
    await tx(async (trx) => {
      if (ok.length) await trx.updateTable("push_subscriptions").set({ last_success_at: sql`now()`, failures: 0 }).where("id", "in", ok).execute();
      if (gone.length) await trx.deleteFrom("push_subscriptions").where("id", "in", gone).execute();
      // A device that keeps failing (not "gone", just broken) is dropped after 20 tries.
      if (failed.length) {
        await trx.updateTable("push_subscriptions").set((eb) => ({ failures: eb("failures", "+", 1) })).where("id", "in", failed.map((f) => f.s.id)).execute();
        await trx.deleteFrom("push_subscriptions").where("id", "in", failed.map((f) => f.s.id)).where("failures", ">=", 20).execute();
      }
    });
    return ok.length;
  } catch (e) {
    console.warn(`[push] couldn't push for ${conversationId}: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

/** Where a notification opens: the chat in the inbox. */
export const chatPath = (businessId: string, conversationId: string) => `/b/${businessId}/inbox/${conversationId}`;

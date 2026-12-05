import { recordHumanEcho, recordInboundMessage, recordMessageStatuses, resolveChannelAccount, withSystem } from "@sa/db";
import { parseEchoes, parseStatuses, parseWebhook, verifySignature } from "@sa/whatsapp";
import { getDb } from "@/lib/db";
import { enqueueAgentTurn, enqueueNotifyPush } from "@/lib/jobs";

export const dynamic = "force-dynamic";

/**
 * WhatsApp Cloud API webhook.
 *
 * GET:  Meta's one-time verification when you register the callback URL.
 * POST: message events. The body is signed with the app secret; we check the
 *       signature, store each customer message under the business that owns the
 *       receiving number, and queue an agent turn. Replies are sent by the worker,
 *       so this returns quickly (Meta retries anything that isn't a fast 200).
 */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (expected && p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === expected) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const raw = await req.text();
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    console.error("[whatsapp] WHATSAPP_APP_SECRET is not set; rejecting webhook");
    return new Response("Not configured", { status: 503 });
  }
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), secret)) {
    return new Response("Bad signature", { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  const db = getDb();
  let failed = 0;
  for (const m of parseWebhook(body)) {
    try {
      const businessId = await resolveChannelAccount(db, "whatsapp_cloud", m.phoneNumberId);
      if (!businessId) {
        console.warn(`[whatsapp] message for unlinked number ${m.phoneNumberId}; run db:link-whatsapp`);
        continue;
      }
      const stored = await withSystem(db, { businessId }, (trx) =>
        recordInboundMessage(trx, businessId, {
          provider: "whatsapp_cloud",
          channel: "whatsapp",
          externalAccountId: m.phoneNumberId,
          channelUserId: m.from,
          customerName: m.customerName,
          text: m.text,
          mediaRef: m.mediaId ? `whatsapp:${m.mediaId}` : null,
          channelMessageId: m.messageId,
        }),
      );
      // null = duplicate delivery. A paused conversation waits for a human.
      if (stored && stored.status === "agent") {
        await enqueueAgentTurn({ businessId, conversationId: stored.conversationId, messageId: stored.messageId });
      } else if (stored) {
        // A person is handling this chat: tell their phone (best effort, never fails the webhook).
        await enqueueNotifyPush({ businessId, conversationId: stored.conversationId }).catch((e) => console.warn("[whatsapp] push not queued:", e instanceof Error ? e.message : e));
      }
    } catch (e) {
      failed++;
      console.error(`[whatsapp] failed to store ${m.messageId}:`, e);
    }
  }
  // A teammate replying from the WhatsApp Business app on the same number: record
  // it, and if the agent was handling that chat it goes quiet (a person took over).
  for (const e of parseEchoes(body)) {
    try {
      const businessId = await resolveChannelAccount(db, "whatsapp_cloud", e.phoneNumberId);
      if (!businessId) continue;
      await withSystem(db, { businessId }, (trx) =>
        recordHumanEcho(trx, businessId, { externalAccountId: e.phoneNumberId, customerWaId: e.to, text: e.text, channelMessageId: e.messageId }),
      );
    } catch (err) {
      failed++;
      console.error(`[whatsapp] failed to store echo ${e.messageId}:`, err);
    }
  }
  // Delivery ticks (sent / delivered / read / failed) for messages we sent, grouped by number.
  const byNumber = new Map<string, ReturnType<typeof parseStatuses>>();
  for (const st of parseStatuses(body)) byNumber.set(st.phoneNumberId, [...(byNumber.get(st.phoneNumberId) ?? []), st]);
  for (const [phoneNumberId, statuses] of byNumber) {
    try {
      const businessId = await resolveChannelAccount(db, "whatsapp_cloud", phoneNumberId);
      if (!businessId) continue;
      await withSystem(db, { businessId }, (trx) =>
        recordMessageStatuses(trx, businessId, statuses.map((st) => ({ channelMessageId: st.messageId, status: st.status, error: st.error }))),
      );
    } catch (err) {
      // Ticks are cosmetic: log, don't make Meta redeliver the batch for them.
      console.error(`[whatsapp] failed to store ${statuses.length} status update(s):`, err);
    }
  }
  // A 500 makes Meta redeliver the batch; messages already stored are skipped by
  // their wamid, so nothing is answered twice.
  return failed ? new Response("Retry", { status: 500 }) : new Response("OK", { status: 200 });
}

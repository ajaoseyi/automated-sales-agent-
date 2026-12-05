"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { beginHumanReply, canReplyNow, finishHumanReply, keepChat, setAiReplies, type Tx } from "@sa/db";
import { explainSendError, openAccessToken, sendText, WhatsAppSendError } from "@sa/whatsapp";
import { enqueueAgentTurn } from "@/lib/jobs";
import { requireMember, tenant } from "@/lib/session";

export interface InboxActionResult {
  ok?: boolean;
  error?: string;
}

const Id = z.string().uuid();
const Text = z.string().trim().min(1, "Write a message first.").max(4096, "That message is too long for WhatsApp (4,096 characters).");

/** Where the chat lives and what it takes to send into it. */
async function loadTarget(trx: Tx, businessId: string, conversationId: string) {
  const c = await trx
    .selectFrom("conversations as c")
    .innerJoin("customers as cu", "cu.id", "c.customer_id")
    .leftJoin("channel_accounts as ca", "ca.id", "c.channel_account_id")
    .select(["c.id", "c.channel", "c.status", "c.last_inbound_at", "cu.channel_user_id", "ca.id as account_id", "ca.external_id", "ca.status as account_status", "ca.access_token_encrypted"])
    .where("c.id", "=", conversationId)
    .where("c.business_id", "=", businessId)
    .executeTakeFirst();
  if (!c) throw new UserError("That chat no longer exists.");
  return {
    ...c,
    lastInboundAt: c.last_inbound_at ? new Date(c.last_inbound_at as unknown as string).toISOString() : null,
  };
}

class UserError extends Error {}

function check(t: Awaited<ReturnType<typeof loadTarget>>) {
  if (t.status === "closed") throw new UserError("This chat is closed.");
  if (!canReplyNow({ channel: t.channel, lastInboundAt: t.lastInboundAt })) {
    throw new UserError("It's been more than 24 hours since the customer's last message. WhatsApp only allows an approved template now, so wait for them to write again.");
  }
  if (t.channel === "whatsapp") {
    if (!t.external_id || !t.account_id) throw new UserError("This chat's WhatsApp number is no longer connected.");
    if (t.account_status !== "active") throw new UserError("This WhatsApp number is paused or disconnected. Turn it back on under Connections to reply.");
  }
}

/** Send to WhatsApp; returns the provider id, or a sentence explaining the failure. */
async function deliver(businessId: string, t: Awaited<ReturnType<typeof loadTarget>>, body: string): Promise<{ ok: true; channelMessageId: string } | { ok: false; error: string }> {
  try {
    const accessToken = openAccessToken(businessId, t.account_id!, t.access_token_encrypted as Buffer | null);
    const id = await sendText({ phoneNumberId: t.external_id!, accessToken, to: t.channel_user_id, body });
    return { ok: true, channelMessageId: id };
  } catch (e) {
    if (e instanceof WhatsAppSendError) return { ok: false, error: explainSendError(e.code, e.status >= 500 || e.status === 429 ? "WhatsApp is busy; try again in a moment" : e.message) };
    return { ok: false, error: "Couldn't reach WhatsApp; check the connection and try again" };
  }
}

function friendly(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (e instanceof z.ZodError) return e.issues[0]?.message ?? "That isn't valid.";
  console.error("[inbox]", e);
  return "Something went wrong. Try again.";
}

/**
 * A teammate's reply. Any member may reply (owners, admins and team members).
 * Replying takes the chat over from the AI. The message is stored first as
 * "pending" so it shows at once, then sent; a failure stays visible with Retry.
 */
export async function sendReply(businessId: string, conversationId: string, text: string): Promise<InboxActionResult> {
  try {
    const { user } = await requireMember(businessId);
    const body = Text.parse(text);
    Id.parse(conversationId);
    const { target, messageId } = await tenant(businessId, async (trx) => {
      const target = await loadTarget(trx, businessId, conversationId);
      check(target);
      const { messageId } = await beginHumanReply(trx, businessId, user.id, conversationId, body);
      return { target, messageId };
    });
    if (target.channel === "whatsapp") {
      const r = await deliver(businessId, target, body);
      await tenant(businessId, (trx) => finishHumanReply(trx, messageId, r));
      revalidatePath(`/b/${businessId}/inbox`);
      if (!r.ok) return { error: `Not sent: ${r.error}.` };
    }
    revalidatePath(`/b/${businessId}/inbox`);
    return { ok: true };
  } catch (e) {
    return { error: friendly(e) };
  }
}

/** Send a failed reply again. No automatic retries: a reply hours later is worse than a clear failure. */
export async function retryReply(businessId: string, messageId: string): Promise<InboxActionResult> {
  try {
    await requireMember(businessId);
    Id.parse(messageId);
    const prep = await tenant(businessId, async (trx) => {
      const m = await trx.selectFrom("messages").select(["conversation_id", "text", "status", "sender"]).where("id", "=", messageId).executeTakeFirst();
      if (!m || m.sender !== "human" || m.status !== "failed" || !m.text) throw new UserError("That message can't be sent again.");
      const target = await loadTarget(trx, businessId, m.conversation_id);
      check(target);
      await trx.updateTable("messages").set({ status: "pending", error: null }).where("id", "=", messageId).execute();
      return { target, text: m.text };
    });
    const r = await deliver(businessId, prep.target, prep.text);
    await tenant(businessId, (trx) => finishHumanReply(trx, messageId, r));
    revalidatePath(`/b/${businessId}/inbox`);
    return r.ok ? { ok: true } : { error: `Still not sent: ${r.error}.` };
  } catch (e) {
    return { error: friendly(e) };
  }
}

/**
 * The "AI replies in this chat" checkbox. On: the AI owns the chat again, and
 * answers the customer's last message now if nobody has. Off: a person owns it.
 */
export async function setAi(businessId: string, conversationId: string, on: boolean): Promise<InboxActionResult> {
  try {
    await requireMember(businessId);
    Id.parse(conversationId);
    const r = await tenant(businessId, async (trx) => {
      const target = await loadTarget(trx, businessId, conversationId);
      const res = await setAiReplies(trx, conversationId, on);
      return { ...res, inWindow: canReplyNow({ channel: target.channel, lastInboundAt: target.lastInboundAt }) };
    });
    if (r.answerMessageId && r.inWindow) {
      await enqueueAgentTurn({ businessId, conversationId, messageId: r.answerMessageId, handback: true });
    }
    revalidatePath(`/b/${businessId}/inbox`);
    return { ok: true };
  } catch (e) {
    return { error: friendly(e) };
  }
}

/** "Keep it with me" on the 12-hour reminder: the person keeps the chat and the clock restarts. */
export async function keepChatAction(businessId: string, conversationId: string): Promise<InboxActionResult> {
  try {
    await requireMember(businessId);
    Id.parse(conversationId);
    const changed = await tenant(businessId, (trx) => keepChat(trx, conversationId));
    revalidatePath(`/b/${businessId}/inbox`);
    return changed ? { ok: true } : { error: "The AI is already handling this chat." };
  } catch (e) {
    return { error: friendly(e) };
  }
}

import type { BusinessJob, Db } from "@sa/db";
import { businessHandler } from "../handler";
import { chatPath, pushToMembers } from "../push/notify";
import { maskNumber } from "./notify-handoff";

export interface NotifyPushJob extends BusinessJob {
  conversationId: string;
}

/**
 * A customer wrote in a chat a person is handling: push it to the devices that
 * want it ("mine" for the people handling the chat, "all" for everyone).
 * Queued per conversation with a short delay, so a burst of messages becomes
 * one notification showing the latest; the tag replaces the previous one.
 */
export function notifyPushHandler(db: Db) {
  return businessHandler<NotifyPushJob>(db, async ({ job, tx }) => {
    const { businessId, conversationId } = job.data;
    const c = await tx(async (trx) => {
      const convo = await trx
        .selectFrom("conversations")
        .innerJoin("customers", "customers.id", "conversations.customer_id")
        .select(["conversations.status", "conversations.channel", "customers.name", "customers.channel_user_id"])
        .where("conversations.id", "=", conversationId)
        .executeTakeFirst();
      if (!convo) return null;
      const latest = await trx
        .selectFrom("messages")
        .select("text")
        .where("conversation_id", "=", conversationId)
        .where("direction", "=", "inbound")
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .executeTakeFirst();
      return { ...convo, text: latest?.text ?? null };
    });
    // The AI is answering it again: no need to bother anyone.
    if (!c || c.status !== "paused_for_human") return;
    const who = c.name ?? (c.channel === "sandbox" ? "Test chat" : maskNumber(c.channel_user_id));
    await pushToMembers(tx, businessId, conversationId, "message", {
      title: `${c.channel === "sandbox" ? "[Test] " : ""}${who}`,
      body: c.text ?? "New message",
      url: chatPath(businessId, conversationId),
      tag: `chat-${conversationId}`,
    });
  });
}

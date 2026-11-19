import { sql, type Db, type Tx } from "./client";
import type { ChannelProvider, ConversationStatus } from "./types";

/**
 * Resolve a provider number id (WhatsApp: phone_number_id) to its business.
 * Runs before any tenant context exists, through a SECURITY DEFINER function.
 */
export async function resolveChannelAccount(db: Db, provider: ChannelProvider, externalId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(externalId)) return null;
  const { rows } = await sql<{ id: string | null }>`select app.resolve_channel_account(${provider}, ${externalId}) as id`.execute(db);
  return rows[0]?.id ?? null;
}

export interface InboundMessage {
  provider: ChannelProvider;
  /** Channel name stored on customers / conversations ('whatsapp'). */
  channel: string;
  /** Provider number id the message arrived on. */
  externalAccountId: string;
  /** Customer id on the channel (WhatsApp: wa_id, e.g. 2348012345678). */
  channelUserId: string;
  customerName?: string | null;
  text: string | null;
  mediaRef?: string | null;
  /** Provider message id, used to drop webhook retries. */
  channelMessageId: string;
}

export interface InboundResult {
  conversationId: string;
  messageId: string;
  status: ConversationStatus;
}

/**
 * Store one inbound message: upsert the customer, reuse their open conversation
 * on this number (or start one), insert the message. Returns null when the
 * message was already stored (webhook retry). Run inside withSystem.
 */
export async function recordInboundMessage(trx: Tx, businessId: string, m: InboundMessage): Promise<InboundResult | null> {
  const account = await trx
    .selectFrom("channel_accounts")
    .select("id")
    .where("provider", "=", m.provider)
    .where("external_id", "=", m.externalAccountId)
    .executeTakeFirstOrThrow();

  const customer = await trx
    .insertInto("customers")
    .values({ business_id: businessId, channel: m.channel, channel_user_id: m.channelUserId, name: m.customerName ?? null })
    .onConflict((oc) =>
      oc.columns(["business_id", "channel", "channel_user_id"]).doUpdateSet((eb) => ({
        name: eb.fn.coalesce("excluded.name", "customers.name"),
      })),
    )
    .returning("id")
    .executeTakeFirstOrThrow();

  let conversation = await trx
    .selectFrom("conversations")
    .select(["id", "status"])
    .where("customer_id", "=", customer.id)
    .where("channel_account_id", "=", account.id)
    .where("status", "!=", "closed")
    .orderBy("last_message_at", "desc")
    .executeTakeFirst();
  conversation ??= await trx
    .insertInto("conversations")
    .values({ business_id: businessId, customer_id: customer.id, channel: m.channel, channel_account_id: account.id })
    .returning(["id", "status"])
    .executeTakeFirstOrThrow();

  const message = await trx
    .insertInto("messages")
    .values({
      business_id: businessId,
      conversation_id: conversation.id,
      direction: "inbound",
      sender: "customer",
      text: m.text,
      media_ref: m.mediaRef ?? null,
      channel_message_id: m.channelMessageId,
    })
    .onConflict((oc) => oc.columns(["business_id", "channel_message_id"]).where("channel_message_id", "is not", null).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!message) return null;

  let status = conversation.status;
  if (status === "paused_for_human" && (await handoffExpired(trx, conversation.id))) status = "agent";

  await trx
    .updateTable("conversations")
    .set({ last_message_at: sql`now()`, ...(status !== conversation.status ? { status, escalation_reason: null, assigned_to: null } : {}) })
    .where("id", "=", conversation.id)
    .execute();
  return { conversationId: conversation.id, messageId: message.id, status };
}

/** After a handoff, the agent takes the chat back once the business side has been quiet this long. */
export const HANDOFF_WINDOW_HOURS = 12;

/**
 * True when nobody on the business side (the agent's handoff message or a human
 * teammate) has sent anything in the last HANDOFF_WINDOW_HOURS.
 */
async function handoffExpired(trx: Tx, conversationId: string): Promise<boolean> {
  const last = await trx
    .selectFrom("messages")
    .select(sql<boolean>`created_at < now() - make_interval(hours => ${HANDOFF_WINDOW_HOURS})`.as("expired"))
    .where("conversation_id", "=", conversationId)
    .where("direction", "=", "outbound")
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  return last ? last.expired : true;
}

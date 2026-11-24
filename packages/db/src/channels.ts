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

/** The business that owns a number, whatever its status (null: not linked anywhere). */
export async function channelAccountOwner(db: Db | Tx, provider: ChannelProvider, externalId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(externalId)) return null;
  const { rows } = await sql<{ id: string | null }>`select app.channel_account_owner(${provider}, ${externalId}) as id`.execute(db);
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
    .set({
      last_message_at: sql`now()`,
      last_inbound_at: sql`now()`,
      ...(status !== conversation.status ? { status, escalation_reason: null, assigned_to: null, paused_at: null, handoff_notified_at: null } : {}),
    })
    .where("id", "=", conversation.id)
    .execute();
  return { conversationId: conversation.id, messageId: message.id, status };
}

/** After a handoff, the agent takes the chat back once the business side has been quiet this long. */
export const HANDOFF_WINDOW_HOURS = 12;

/**
 * True when the business side has been quiet for HANDOFF_WINDOW_HOURS: nothing
 * sent since the chat was paused. Handoffs are silent (no message), so the
 * pause time itself starts the clock; a teammate's reply restarts it.
 */
async function handoffExpired(trx: Tx, conversationId: string): Promise<boolean> {
  const row = await trx
    .selectFrom("conversations")
    .select(
      sql<boolean>`coalesce(greatest(paused_at, (select max(m.created_at) from messages m where m.conversation_id = conversations.id and m.direction = 'outbound')), last_message_at)
        < now() - make_interval(hours => ${HANDOFF_WINDOW_HOURS})`.as("expired"),
    )
    .where("id", "=", conversationId)
    .executeTakeFirst();
  return row ? row.expired : true;
}

// ---------------------------------------------------------------- teammate replies from the phone
export interface HumanEcho {
  /** Business number id the message was sent from. */
  externalAccountId: string;
  /** Customer's WhatsApp id. */
  customerWaId: string;
  text: string | null;
  channelMessageId: string;
}

/**
 * A message a teammate sent from the WhatsApp Business app on the same number
 * (coexistence "echo"). Stored as a human message. If the agent was handling
 * the chat, it goes quiet: a person has taken over. Run inside withSystem.
 * Returns null for duplicates.
 */
export async function recordHumanEcho(trx: Tx, businessId: string, e: HumanEcho): Promise<{ conversationId: string; paused: boolean } | null> {
  const account = await trx
    .selectFrom("channel_accounts")
    .select("id")
    .where("provider", "=", "whatsapp_cloud")
    .where("external_id", "=", e.externalAccountId)
    .executeTakeFirstOrThrow();
  const customer = await trx
    .insertInto("customers")
    .values({ business_id: businessId, channel: "whatsapp", channel_user_id: e.customerWaId, name: null })
    .onConflict((oc) => oc.columns(["business_id", "channel", "channel_user_id"]).doUpdateSet({ channel: "whatsapp" }))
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
    .values({
      business_id: businessId,
      customer_id: customer.id,
      channel: "whatsapp",
      channel_account_id: account.id,
      status: "paused_for_human",
      paused_at: sql`now()`,
      escalation_reason: "teammate started the chat from the phone",
    })
    .returning(["id", "status"])
    .executeTakeFirstOrThrow();
  const msg = await trx
    .insertInto("messages")
    .values({ business_id: businessId, conversation_id: conversation.id, direction: "outbound", sender: "human", text: e.text, channel_message_id: e.channelMessageId })
    .onConflict((oc) => oc.columns(["business_id", "channel_message_id"]).where("channel_message_id", "is not", null).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!msg) return null;
  const takeOver = conversation.status === "agent";
  await trx
    .updateTable("conversations")
    .set({
      last_message_at: sql`now()`,
      ...(takeOver ? { status: "paused_for_human" as const, paused_at: sql`now()`, escalation_reason: "teammate replied from the phone" } : {}),
    })
    .where("id", "=", conversation.id)
    .execute();
  await trx
    .insertInto("usage_events")
    .values({ business_id: businessId, kind: "message", channel: "whatsapp", direction: "outbound", sender: "human", conversation_id: conversation.id })
    .execute();
  return { conversationId: conversation.id, paused: takeOver };
}

// ---------------------------------------------------------------- sandbox
/** The test chat (/chat/<token>): one visitor = one browser id; no provider account. */
export const SANDBOX_CHANNEL = "sandbox";
/** Messages a sandbox visitor may send per conversation per hour (free-tier model budget). */
export const SANDBOX_MAX_PER_HOUR = 40;

/**
 * Store a sandbox visitor's message (withSystem, scoped to the link's business).
 * Returns null when the visitor is over the hourly limit, or "busy" while the
 * agent is still answering the previous message.
 */
export async function recordSandboxMessage(
  trx: Tx,
  businessId: string,
  m: { visitorId: string; text: string },
): Promise<InboundResult | "busy" | "limited"> {
  const customer = await trx
    .insertInto("customers")
    .values({ business_id: businessId, channel: SANDBOX_CHANNEL, channel_user_id: m.visitorId, name: null })
    .onConflict((oc) => oc.columns(["business_id", "channel", "channel_user_id"]).doUpdateSet({ channel: SANDBOX_CHANNEL }))
    .returning("id")
    .executeTakeFirstOrThrow();
  let conversation = await trx
    .selectFrom("conversations")
    .select(["id", "status"])
    .where("customer_id", "=", customer.id)
    .where("channel", "=", SANDBOX_CHANNEL)
    .where("status", "!=", "closed")
    .orderBy("last_message_at", "desc")
    .executeTakeFirst();
  conversation ??= await trx
    .insertInto("conversations")
    .values({ business_id: businessId, customer_id: customer.id, channel: SANDBOX_CHANNEL })
    .returning(["id", "status"])
    .executeTakeFirstOrThrow();

  const recent = await trx
    .selectFrom("messages")
    .select([sql<number>`count(*) filter (where direction = 'inbound' and created_at > now() - interval '1 hour')`.as("n")])
    .where("conversation_id", "=", conversation.id)
    .executeTakeFirstOrThrow();
  if (Number(recent.n) >= SANDBOX_MAX_PER_HOUR) return "limited";
  const last = await trx.selectFrom("messages").select(["direction", sql<boolean>`created_at > now() - interval '90 seconds'`.as("fresh")]).where("conversation_id", "=", conversation.id).orderBy("created_at", "desc").executeTakeFirst();
  // One reply per turn: while the agent is answering, don't stack messages (unless it's been stuck a while).
  if (conversation.status === "agent" && last?.direction === "inbound" && last.fresh) return "busy";

  const message = await trx
    .insertInto("messages")
    .values({ business_id: businessId, conversation_id: conversation.id, direction: "inbound", sender: "customer", text: m.text })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx.updateTable("conversations").set({ last_message_at: sql`now()`, last_inbound_at: sql`now()` }).where("id", "=", conversation.id).execute();
  await trx.insertInto("usage_events").values({ business_id: businessId, kind: "message", channel: SANDBOX_CHANNEL, direction: "inbound", sender: "customer", conversation_id: conversation.id }).execute();
  return { conversationId: conversation.id, messageId: message.id, status: conversation.status };
}

/** Start a fresh sandbox conversation for this visitor (closes the current one). */
export async function resetSandboxConversation(trx: Tx, visitorId: string) {
  await trx
    .updateTable("conversations")
    .set({ status: "closed" })
    .where("channel", "=", SANDBOX_CHANNEL)
    .where("status", "!=", "closed")
    .where("customer_id", "in", (eb) => eb.selectFrom("customers").select("id").where("channel", "=", SANDBOX_CHANNEL).where("channel_user_id", "=", visitorId))
    .execute();
}

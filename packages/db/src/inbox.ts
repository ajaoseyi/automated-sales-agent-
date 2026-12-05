import { sql, type Tx } from "./client";
import { HANDBACK_TAKEOVER_HOURS, pauseFields, RESUME_AI } from "./channels";
import type { ConversationStatus, MessageStatus, MsgSender } from "./types";

/**
 * Team inbox: teammates read every chat and reply from the dashboard. One owner
 * per chat at a time: status 'agent' (the AI replies) or 'paused_for_human'
 * (a person does). A person replying takes the chat over; ticking "AI replies"
 * hands it back.
 */

/** WhatsApp only allows free-form messages this long after the customer's last one. */
export const REPLY_WINDOW_HOURS = 24;

export type InboxFilter = "needs_person" | "mine" | "all";

export interface InboxRow {
  id: string;
  channel: string;
  status: ConversationStatus;
  assignedTo: string | null;
  escalationReason: string | null;
  customerName: string | null;
  customerNumber: string;
  lastMessageAt: string;
  lastText: string | null;
  lastSender: MsgSender | null;
  unread: boolean;
}

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

/**
 * Conversations for the list, newest first. Run under withTenant (RLS scopes
 * it to the business). "Mine" = assigned to me, or chats I've replied in.
 */
export async function listInbox(
  trx: Tx,
  businessId: string,
  userId: string,
  opts: { filter?: InboxFilter; search?: string; limit?: number } = {},
): Promise<InboxRow[]> {
  const filter = opts.filter ?? "all";
  const search = opts.search?.trim().slice(0, 60);
  let q = trx
    .selectFrom("conversations as c")
    .innerJoin("customers as cu", "cu.id", "c.customer_id")
    .leftJoin("conversation_reads as r", (j) => j.onRef("r.conversation_id", "=", "c.id").on("r.user_id", "=", userId))
    .select([
      "c.id",
      "c.channel",
      "c.status",
      "c.assigned_to",
      "c.escalation_reason",
      "c.last_message_at",
      "cu.name",
      "cu.channel_user_id",
      "r.last_read_at",
      (eb) =>
        eb.selectFrom("messages as m").select("m.text").whereRef("m.conversation_id", "=", "c.id").orderBy("m.created_at", "desc").orderBy("m.id", "desc").limit(1).as("last_text"),
      (eb) =>
        eb.selectFrom("messages as m").select("m.sender").whereRef("m.conversation_id", "=", "c.id").orderBy("m.created_at", "desc").orderBy("m.id", "desc").limit(1).as("last_sender"),
      (eb) =>
        eb.selectFrom("messages as m").select((e) => e.fn.max("m.created_at").as("t")).whereRef("m.conversation_id", "=", "c.id").where("m.direction", "=", "inbound").as("last_inbound"),
    ])
    .where("c.business_id", "=", businessId)
    .where("c.status", "!=", "closed");
  if (filter === "needs_person") q = q.where("c.status", "=", "paused_for_human");
  if (filter === "mine") {
    q = q.where((eb) =>
      eb.or([
        eb("c.assigned_to", "=", userId),
        eb.exists(eb.selectFrom("messages as m").select("m.id").whereRef("m.conversation_id", "=", "c.id").where("m.sender_user_id", "=", userId)),
      ]),
    );
  }
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const digits = search.replace(/\D/g, "");
    q = q.where((eb) => eb.or([eb("cu.name", "ilike", like), ...(digits.length >= 3 ? [eb("cu.channel_user_id", "like", `%${digits}%`)] : [])]));
  }
  const rows = await q.orderBy("c.last_message_at", "desc").limit(Math.min(opts.limit ?? 100, 200)).execute();
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel,
    status: r.status,
    assignedTo: r.assigned_to,
    escalationReason: r.escalation_reason,
    customerName: r.name,
    customerNumber: r.channel_user_id,
    lastMessageAt: iso(r.last_message_at)!,
    lastText: r.last_text ?? null,
    lastSender: (r.last_sender as MsgSender | null) ?? null,
    // Unread: the customer wrote after I last opened the chat.
    unread: !!r.last_inbound && (!r.last_read_at || new Date(r.last_inbound as unknown as string) > new Date(r.last_read_at as unknown as string)),
  }));
}

export interface ThreadMessage {
  id: string;
  direction: "inbound" | "outbound";
  sender: MsgSender;
  senderName: string | null;
  text: string | null;
  mediaRef: string | null;
  status: MessageStatus | null;
  error: string | null;
  createdAt: string;
}

export interface Thread {
  id: string;
  channel: string;
  status: ConversationStatus;
  escalationReason: string | null;
  summary: string | null;
  facts: Record<string, unknown>;
  customerName: string | null;
  customerNumber: string;
  /** Business number id the chat is on (null for test chats). */
  phoneNumberId: string | null;
  channelAccountId: string | null;
  lastInboundAt: string | null;
  /** When the reply window closes; null when the channel has none (test chat) or it never opened. */
  windowClosesAt: string | null;
  /** The hand-back reminder went out: the AI takes the chat back at takeoverAt unless someone acts. */
  handbackRemindedAt: string | null;
  takeoverAt: string | null;
  messages: ThreadMessage[];
  order: { items: unknown; totalKobo: string; status: string } | null;
}

/** One conversation with its latest messages (oldest first). Run under withTenant. */
export async function loadThread(trx: Tx, conversationId: string, limit = 300): Promise<Thread | null> {
  const c = await trx
    .selectFrom("conversations as c")
    .innerJoin("customers as cu", "cu.id", "c.customer_id")
    .leftJoin("channel_accounts as ca", "ca.id", "c.channel_account_id")
    .select(["c.id", "c.channel", "c.status", "c.escalation_reason", "c.summary", "c.facts", "c.last_inbound_at", "c.channel_account_id", "c.handback_reminded_at", "cu.name", "cu.channel_user_id", "ca.external_id"])
    .where("c.id", "=", conversationId)
    .executeTakeFirst();
  if (!c) return null;
  const rows = await trx
    .selectFrom("messages as m")
    .leftJoin("user as u", "u.id", "m.sender_user_id")
    .select(["m.id", "m.direction", "m.sender", "m.text", "m.media_ref", "m.status", "m.error", "m.created_at", "u.name as user_name", "u.email as user_email"])
    .where("m.conversation_id", "=", conversationId)
    .orderBy("m.created_at", "desc")
    .orderBy("m.id", "desc")
    .limit(limit)
    .execute();
  const order = await trx
    .selectFrom("orders")
    .select(["items", "total_kobo", "status"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  const lastInbound = iso(c.last_inbound_at);
  return {
    id: c.id,
    channel: c.channel,
    status: c.status,
    escalationReason: c.escalation_reason,
    summary: c.summary,
    facts: (c.facts ?? {}) as Record<string, unknown>,
    customerName: c.name,
    customerNumber: c.channel_user_id,
    phoneNumberId: c.external_id ?? null,
    channelAccountId: c.channel_account_id,
    lastInboundAt: lastInbound,
    windowClosesAt: c.channel === "whatsapp" && lastInbound ? new Date(Date.parse(lastInbound) + REPLY_WINDOW_HOURS * 3600_000).toISOString() : null,
    handbackRemindedAt: c.status === "paused_for_human" ? iso(c.handback_reminded_at) : null,
    takeoverAt: c.status === "paused_for_human" && c.handback_reminded_at ? new Date(Date.parse(iso(c.handback_reminded_at)!) + HANDBACK_TAKEOVER_HOURS * 3600_000).toISOString() : null,
    messages: rows.reverse().map((m) => ({
      id: m.id,
      direction: m.direction,
      sender: m.sender,
      senderName: m.sender === "human" ? (m.user_name || m.user_email || null) : null,
      text: m.text,
      mediaRef: m.media_ref,
      status: m.status,
      error: m.error,
      createdAt: iso(m.created_at)!,
    })),
    order: order ? { items: order.items, totalKobo: String(order.total_kobo), status: order.status } : null,
  };
}

/** Whether a free-form reply is allowed now. Test chats have no window. */
export function canReplyNow(t: Pick<Thread, "channel" | "lastInboundAt">, now = new Date()): boolean {
  if (t.channel !== "whatsapp") return true;
  if (!t.lastInboundAt) return false;
  return now.getTime() - Date.parse(t.lastInboundAt) < REPLY_WINDOW_HOURS * 3600_000;
}

/** Remember that this user has seen the chat up to now. Run under withTenant. */
export async function markRead(trx: Tx, businessId: string, userId: string, conversationId: string) {
  await trx
    .insertInto("conversation_reads")
    .values({ user_id: userId, conversation_id: conversationId, business_id: businessId })
    .onConflict((oc) => oc.columns(["user_id", "conversation_id"]).doUpdateSet({ last_read_at: sql`now()` }))
    .execute();
}

export async function logEvent(trx: Tx, action: string, object: string, objectId: string, after: Record<string, unknown> = {}) {
  await sql`select app.log_event(${action}, ${object}, ${objectId}, ${JSON.stringify(after)}::jsonb)`.execute(trx);
}

/**
 * Store a teammate's reply as pending and make sure a person owns the chat.
 * Sending happens after this transaction commits, then finishHumanReply
 * records the outcome. Run under withTenant.
 */
export async function beginHumanReply(trx: Tx, businessId: string, userId: string, conversationId: string, text: string): Promise<{ messageId: string; tookOver: boolean }> {
  const convo = await trx.selectFrom("conversations").select(["status", "channel"]).where("id", "=", conversationId).forUpdate().executeTakeFirstOrThrow();
  const tracked = convo.channel === "whatsapp";
  const msg = await trx
    .insertInto("messages")
    .values({
      business_id: businessId,
      conversation_id: conversationId,
      direction: "outbound",
      sender: "human",
      sender_user_id: userId,
      text,
      status: tracked ? "pending" : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const tookOver = convo.status === "agent";
  await trx
    .updateTable("conversations")
    .set({
      last_message_at: sql`now()`,
      // Taking over: nobody needs alerting, the person is already here. Either way a
      // reply restarts the hand-back clock (it counts the latest human message).
      ...(tookOver ? { ...pauseFields("person", "a teammate replied from the inbox"), handoff_notified_at: sql`now()` } : { handback_reminded_at: null }),
    })
    .where("id", "=", conversationId)
    .execute();
  await trx.insertInto("usage_events").values({ business_id: businessId, kind: "message", channel: convo.channel, direction: "outbound", sender: "human", conversation_id: conversationId }).execute();
  await logEvent(trx, "human_reply", "conversation", conversationId, { message_id: msg.id, took_over: tookOver });
  return { messageId: msg.id, tookOver };
}

/** Record how sending a teammate's reply went. */
export async function finishHumanReply(trx: Tx, messageId: string, r: { ok: true; channelMessageId: string } | { ok: false; error: string }) {
  await trx
    .updateTable("messages")
    .set(r.ok ? { status: "sent", channel_message_id: r.channelMessageId, error: null } : { status: "failed", error: r.error.slice(0, 300) })
    .where("id", "=", messageId)
    .where("status", "in", ["pending", "failed"])
    .execute();
}

/**
 * The "AI replies in this chat" checkbox. Turning it on hands the chat back and
 * returns the customer's unanswered message, if any, so the caller can queue
 * an agent turn for it. Run under withTenant.
 */
export async function setAiReplies(trx: Tx, conversationId: string, on: boolean): Promise<{ changed: boolean; answerMessageId: string | null }> {
  const convo = await trx.selectFrom("conversations").select(["status"]).where("id", "=", conversationId).forUpdate().executeTakeFirstOrThrow();
  if (convo.status === "closed") return { changed: false, answerMessageId: null };
  const want: ConversationStatus = on ? "agent" : "paused_for_human";
  if (convo.status === want) return { changed: false, answerMessageId: null };
  await trx
    .updateTable("conversations")
    .set(
      on
        ? RESUME_AI
        // Turned off by hand: nobody needs alerting, the person is already here.
        : { ...pauseFields("person", "a teammate turned the AI off"), handoff_notified_at: sql`now()` },
    )
    .where("id", "=", conversationId)
    .execute();
  await logEvent(trx, on ? "ai_on" : "ai_off", "conversation", conversationId);
  if (!on) return { changed: true, answerMessageId: null };
  const last = await trx
    .selectFrom("messages")
    .select(["id", "direction"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  return { changed: true, answerMessageId: last?.direction === "inbound" ? last.id : null };
}

/**
 * "Keep it with me" on the hand-back reminder: the person keeps the chat and
 * the 12-hour clock starts again. Run under withTenant.
 */
export async function keepChat(trx: Tx, conversationId: string): Promise<boolean> {
  const res = await trx
    .updateTable("conversations")
    .set({ paused_at: sql`now()`, handback_reminded_at: null, handback_ended_at: null })
    .where("id", "=", conversationId)
    .where("status", "=", "paused_for_human")
    .executeTakeFirst();
  const changed = Number(res.numUpdatedRows ?? 0) > 0;
  if (changed) await logEvent(trx, "keep_chat", "conversation", conversationId);
  return changed;
}

// ---------------------------------------------------------------- delivery ticks
const RANK: Record<MessageStatus, number> = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

export interface StatusUpdate {
  channelMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  error?: string | null;
}

/**
 * Apply delivery statuses from the provider webhook (withSystem). Ticks only
 * move forward (Meta can deliver "delivered" after "read"); a failure is kept
 * unless the message was already read. Returns the number of rows changed.
 */
export async function recordMessageStatuses(trx: Tx, businessId: string, updates: StatusUpdate[]): Promise<number> {
  let changed = 0;
  for (const u of updates) {
    const lower = (Object.keys(RANK) as MessageStatus[]).filter((s) => (u.status === "failed" ? s !== "read" && s !== "failed" : RANK[s] < RANK[u.status]));
    const res = await trx
      .updateTable("messages")
      .set({ status: u.status, error: u.status === "failed" ? (u.error ?? "not delivered").slice(0, 300) : null })
      .where("business_id", "=", businessId)
      .where("channel_message_id", "=", u.channelMessageId)
      .where((eb) => eb.or([eb("status", "is", null), eb("status", "in", lower)]))
      .where("direction", "=", "outbound")
      .executeTakeFirst();
    changed += Number(res.numUpdatedRows ?? 0);
  }
  return changed;
}

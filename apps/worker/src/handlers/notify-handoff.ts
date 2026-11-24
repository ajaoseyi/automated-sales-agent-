import { Resend } from "resend";
import { formatNaira, HANDOFF_WINDOW_HOURS, sql, type BusinessJob, type Db, type Tx } from "@sa/db";
import { sendText } from "@sa/whatsapp";
import { businessHandler } from "../handler";
import { whatsappTokenFor } from "../agent/channel";

export interface NotifyHandoffJob extends BusinessJob {
  conversationId: string;
  reason: string;
}

/**
 * Silent handoff: the agent has stopped replying in a chat. Tell the sales
 * person so they continue it from the same WhatsApp number. Where it goes:
 *  - each handoff contact set in setup: a phone number gets a WhatsApp message
 *    from the business number, an email address gets an email
 *  - if none is set or none could be reached: ALERT_EMAIL_TO, else the
 *    business's owners/admins by email
 * The customer is never told; nothing is sent to them.
 */
export function notifyHandoffHandler(db: Db) {
  return businessHandler<NotifyHandoffJob>(db, async ({ job, tx }) => {
    const { businessId, conversationId, reason } = job.data;
    const ctx = await tx((trx) => loadContext(trx, businessId, conversationId));
    if (!ctx || ctx.status !== "paused_for_human" || ctx.notifiedAt) return; // resumed meanwhile, or already done

    const alert = buildAlert({ ...ctx, reason, businessId, conversationId });
    const delivered: string[] = [];
    const failures: string[] = [];
    for (const c of ctx.contacts) {
      try {
        if (isEmail(c)) await sendEmail(c, alert.subject, alert.text);
        else if (ctx.whatsappNumberId) await sendText({ phoneNumberId: ctx.whatsappNumberId, accessToken: ctx.whatsappToken, to: toWaId(c), body: alert.text });
        else throw new Error("no WhatsApp number linked to send from");
        delivered.push(isEmail(c) ? "email" : "whatsapp");
      } catch (e) {
        // WhatsApp only allows free-form messages within 24h of the contact's last message to the business number.
        failures.push(`${isEmail(c) ? "email" : "whatsapp"}: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
      }
    }
    if (!delivered.length) {
      const fallback = (process.env.ALERT_EMAIL_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      for (const to of fallback.length ? fallback : ctx.adminEmails) {
        try {
          await sendEmail(to, alert.subject, alert.text);
          delivered.push("email-fallback");
        } catch (e) {
          failures.push(`fallback email: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
        }
      }
    }
    if (!delivered.length) throw new Error(`handoff alert not delivered (${failures.join("; ") || "no contact"})`); // pg-boss retries
    if (failures.length) console.warn(`[notify-handoff] ${conversationId}: partly delivered (${failures.join("; ")})`);
    await tx((trx) => trx.updateTable("conversations").set({ handoff_notified_at: sql`now()` }).where("id", "=", conversationId).execute());
    console.log(`[notify-handoff] ${conversationId}: alerted via ${[...new Set(delivered)].join(", ")}`);
  });
}

async function loadContext(trx: Tx, businessId: string, conversationId: string) {
  const c = await trx
    .selectFrom("conversations")
    .innerJoin("customers", "customers.id", "conversations.customer_id")
    .leftJoin("channel_accounts", "channel_accounts.id", "conversations.channel_account_id")
    .select(["conversations.status", "conversations.channel", "conversations.handoff_notified_at", "conversations.summary", "customers.name", "customers.channel_user_id", "channel_accounts.external_id", "channel_accounts.mode"])
    .where("conversations.id", "=", conversationId)
    .executeTakeFirst();
  if (!c) return null;
  const business = await trx.selectFrom("businesses").select("name").where("id", "=", businessId).executeTakeFirstOrThrow();
  const last = await trx
    .selectFrom("messages")
    .select("text")
    .where("conversation_id", "=", conversationId)
    .where("direction", "=", "inbound")
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  const order = await trx
    .selectFrom("orders")
    .select(["items", "total_kobo", "status"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  const contacts = await trx
    .selectFrom("escalation_rules")
    .select("escalation_contact")
    .distinct()
    .where("escalation_contact", "is not", null)
    .where("status", "=", "approved")
    .execute();
  // A sandbox chat has no number of its own; alerts by WhatsApp go from the business's linked number.
  const number =
    c.external_id ??
    (await trx.selectFrom("channel_accounts").select("external_id").where("provider", "=", "whatsapp_cloud").where("status", "=", "active").orderBy("created_at").executeTakeFirst())?.external_id ??
    null;
  const admins = await trx
    .selectFrom("memberships")
    .innerJoin("user", "user.id", "memberships.user_id")
    .select("user.email")
    .where("memberships.business_id", "=", businessId)
    .where("memberships.role", "in", ["owner", "admin"])
    .execute();
  return {
    status: c.status,
    notifiedAt: c.handoff_notified_at,
    sandbox: c.channel === "sandbox",
    coexistence: c.mode === "coexistence",
    customerName: c.name,
    customerId: c.channel_user_id,
    businessName: business.name,
    lastMessage: last?.text ?? null,
    summary: c.summary,
    order: order ? orderLine(order) : null,
    contacts: contacts.map((x) => x.escalation_contact!).filter(Boolean),
    whatsappNumberId: number,
    whatsappToken: number ? await whatsappTokenFor(trx, businessId, number) : undefined,
    adminEmails: admins.map((a) => a.email).filter((e) => !e.endsWith("@example.com")),
  };
}

/** "+234 803 123 4567" -> "2348031234567"; "0803…" -> "234803…". */
export function toWaId(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return d.startsWith("0") && d.length === 11 ? `234${d.slice(1)}` : d;
}
const isEmail = (s: string) => /@/.test(s);
/** Show enough of the customer's number to find the chat on the phone, not all of it. */
export const maskNumber = (n: string) => (/^\d{8,}$/.test(n) ? `+${n.slice(0, 3)} ••• ${n.slice(-4)}` : "a test-chat visitor");

const ORDER_STATUS = { pending_payment: "not paid yet", paid: "paid", fulfilled: "completed", cancelled: "cancelled" } as const;

/** "2 × Tote (Black) — ₦41,500, not paid yet" */
export function orderLine(o: { items: unknown; total_kobo: string | number; status: keyof typeof ORDER_STATUS }): string {
  const items = Array.isArray(o.items)
    ? (o.items as { qty: number; name: string; option?: string | null }[]).map((i) => `${i.qty} × ${i.name}${i.option ? ` (${i.option})` : ""}`).join(", ")
    : "order";
  return `${items} — ${formatNaira(o.total_kobo)}, ${ORDER_STATUS[o.status]}`.slice(0, 300);
}

export function buildAlert(a: {
  businessName: string;
  customerName: string | null;
  customerId: string;
  sandbox: boolean;
  lastMessage: string | null;
  reason: string;
  /** Rolling summary of a long chat, when there is one. */
  summary?: string | null;
  /** The chat's latest order, one line. */
  order?: string | null;
  /** For the link straight to the chat in the inbox. */
  businessId?: string;
  conversationId?: string;
  /** The number is shared with the WhatsApp Business app, so the phone works too. */
  coexistence?: boolean;
}) {
  const who = a.customerName ? `${a.customerName} (${maskNumber(a.customerId)})` : maskNumber(a.customerId);
  const quote =
    (a.summary ? `\nSo far: ${a.summary.slice(0, 600)}` : "") +
    (a.order ? `\nOrder: ${a.order}` : "") +
    (a.lastMessage ? `\nLast message: “${a.lastMessage.slice(0, 200)}”` : "");
  const app = process.env.APP_URL?.replace(/\/$/, "");
  const dash = app ? `\nOpen the chat: ${app}${a.businessId && a.conversationId ? `/b/${a.businessId}/inbox/${a.conversationId}` : "/dashboard"}` : "";
  const test = a.sandbox ? "[TEST CHAT] " : "";
  return {
    subject: `${test}${a.businessName}: a customer needs you`,
    text:
      `🔔 ${test}${a.businessName} — ${who} needs a person.\nReason: ${a.reason}.${quote}\n\n` +
      `The assistant has gone quiet in this chat. Reply to them from the inbox on the dashboard${a.coexistence ? " or the WhatsApp Business app" : ""}. ` +
      `If nobody replies for ${HANDOFF_WINDOW_HOURS} hours, the assistant picks the chat back up.${dash}`,
  };
}

let resend: Resend | null = null;
async function sendEmail(to: string, subject: string, text: string) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log(`[notify-handoff:dev] email to=${to} subject="${subject}"\n${text}`);
    return;
  }
  resend ??= new Resend(key);
  const { error } = await resend.emails.send({ from: process.env.EMAIL_FROM ?? "Sales Agent <no-reply@example.com>", to, subject, text });
  if (error) throw new Error(`Resend: ${error.message}`);
}

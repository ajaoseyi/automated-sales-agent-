import { Resend } from "resend";
import { HANDOFF_WINDOW_HOURS, sql, type BusinessJob, type Db, type Tx } from "@sa/db";
import { sendText } from "@sa/whatsapp";
import { businessHandler } from "../handler";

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

    const alert = buildAlert({ ...ctx, reason });
    const delivered: string[] = [];
    const failures: string[] = [];
    for (const c of ctx.contacts) {
      try {
        if (isEmail(c)) await sendEmail(c, alert.subject, alert.text);
        else if (ctx.whatsappNumberId) await sendText({ phoneNumberId: ctx.whatsappNumberId, to: toWaId(c), body: alert.text });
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
    .select(["conversations.status", "conversations.channel", "conversations.handoff_notified_at", "customers.name", "customers.channel_user_id", "channel_accounts.external_id"])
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
    (await trx.selectFrom("channel_accounts").select("external_id").where("provider", "=", "whatsapp_cloud").orderBy("created_at").executeTakeFirst())?.external_id ??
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
    customerName: c.name,
    customerId: c.channel_user_id,
    businessName: business.name,
    lastMessage: last?.text ?? null,
    contacts: contacts.map((x) => x.escalation_contact!).filter(Boolean),
    whatsappNumberId: number,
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

export function buildAlert(a: { businessName: string; customerName: string | null; customerId: string; sandbox: boolean; lastMessage: string | null; reason: string }) {
  const who = a.customerName ? `${a.customerName} (${maskNumber(a.customerId)})` : maskNumber(a.customerId);
  const quote = a.lastMessage ? `\nLast message: “${a.lastMessage.slice(0, 200)}”` : "";
  const dash = process.env.APP_URL ? `\nOpen the dashboard: ${process.env.APP_URL.replace(/\/$/, "")}/dashboard` : "";
  const test = a.sandbox ? "[TEST CHAT] " : "";
  return {
    subject: `${test}${a.businessName}: a customer needs you`,
    text:
      `🔔 ${test}${a.businessName} — ${who} needs a person.\nReason: ${a.reason}.${quote}\n\n` +
      `The assistant has gone quiet in this chat. Reply to them from the business WhatsApp. ` +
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

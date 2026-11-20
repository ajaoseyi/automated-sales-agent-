import { NextResponse, type NextRequest } from "next/server";
import { sql, withTenant, withUser } from "@sa/db";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const MAX_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const mask = (n: string) => (/^\d{8,}$/.test(n) ? `+${n.slice(0, 3)} ••• ${n.slice(-4)}` : "a test-chat visitor");

/**
 * Chats handed to a person since `since` (ISO time), across every business the
 * signed-in user belongs to. Polled by the dashboard to show browser alerts.
 * Each business is read under its own tenant context (RLS).
 */
export async function GET(req: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const db = getDb();
  // The database's clock, not this server's: paused_at is written with the DB's now(),
  // so comparing against it avoids missed or repeated alerts when the clocks drift.
  const { rows } = await sql<{ now: Date }>`select now() as now`.execute(db);
  const now = new Date(rows[0]!.now);
  const raw = Date.parse(req.nextUrl.searchParams.get("since") ?? "");
  const since = new Date(Math.max(Number.isFinite(raw) ? raw : now.getTime(), now.getTime() - MAX_LOOKBACK_MS));

  const memberships = await withUser(db, { userId: user.id }, (trx) =>
    trx.selectFrom("memberships").innerJoin("businesses", "businesses.id", "memberships.business_id").select(["businesses.id", "businesses.name"]).where("memberships.user_id", "=", user.id).execute(),
  );
  const alerts = [];
  for (const b of memberships) {
    const rows = await withTenant(db, { userId: user.id, businessId: b.id }, (trx) =>
      trx
        .selectFrom("conversations")
        .innerJoin("customers", "customers.id", "conversations.customer_id")
        .select([
          "conversations.id",
          "conversations.channel",
          "conversations.escalation_reason",
          "conversations.paused_at",
          "customers.name",
          "customers.channel_user_id",
          (eb) =>
            eb
              .selectFrom("messages")
              .select("messages.text")
              .whereRef("messages.conversation_id", "=", "conversations.id")
              .where("messages.direction", "=", "inbound")
              .orderBy("messages.created_at", "desc")
              .limit(1)
              .as("last_message"),
        ])
        .where("conversations.business_id", "=", b.id)
        .where("conversations.status", "=", "paused_for_human")
        .where("conversations.paused_at", ">", since)
        .orderBy("conversations.paused_at")
        .limit(20)
        .execute(),
    );
    for (const r of rows) {
      alerts.push({
        conversationId: r.id,
        businessId: b.id,
        businessName: b.name,
        test: r.channel === "sandbox",
        customer: r.name ? `${r.name} (${mask(r.channel_user_id)})` : mask(r.channel_user_id),
        reason: r.escalation_reason ?? "needs a person",
        lastMessage: r.last_message ? String(r.last_message).slice(0, 140) : null,
        at: new Date(r.paused_at as unknown as string).toISOString(),
      });
    }
  }
  return NextResponse.json({ now: now.toISOString(), alerts }, { headers: { "cache-control": "no-store" } });
}

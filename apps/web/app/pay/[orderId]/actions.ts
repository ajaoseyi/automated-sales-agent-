"use server";
import { revalidatePath } from "next/cache";
import { formatNaira, resolveOrder, sql, withSystem } from "@sa/db";
import { getDb } from "@/lib/db";

/**
 * Demo checkout: mark the order paid and confirm it in the customer's chat.
 * Only for PAYMENT_PROVIDER=mock; a real provider confirms via its webhook.
 */
export async function payMockOrder(orderId: string): Promise<{ error?: string }> {
  if ((process.env.PAYMENT_PROVIDER ?? "mock") !== "mock") return { error: "Demo payments are switched off." };
  const businessId = await resolveOrder(getDb(), orderId);
  if (!businessId) return { error: "Order not found." };
  await withSystem(getDb(), { businessId }, async (trx) => {
    const o = await trx
      .updateTable("orders")
      .set({ status: "paid", updated_at: sql`now()` })
      .where("id", "=", orderId)
      .where("status", "=", "pending_payment")
      .returning(["conversation_id", "total_kobo"])
      .executeTakeFirst();
    if (o?.conversation_id) {
      await trx
        .insertInto("messages")
        .values({ business_id: businessId, conversation_id: o.conversation_id, direction: "outbound", sender: "agent", text: `Payment of ${formatNaira(o.total_kobo)} received ✅ Thank you! We'll get your order ready.` })
        .execute();
      await trx.updateTable("conversations").set({ last_message_at: sql`now()` }).where("id", "=", o.conversation_id).execute();
    }
  });
  revalidatePath(`/pay/${orderId}`);
  return {};
}

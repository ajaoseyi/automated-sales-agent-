import type { Metadata } from "next";
import { formatNaira, resolveOrder, withSystem } from "@sa/db";
import { getDb } from "@/lib/db";
import { PayButton } from "./PayButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Checkout (demo)", robots: { index: false, follow: false } };

interface Item { name: string; variant: string | null; qty: number; unit_price_kobo: number }

/** Demo checkout for the mock payment provider. The order id in the link is the only key. */
export default async function PayPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const businessId = await resolveOrder(getDb(), orderId);
  const data = businessId
    ? await withSystem(getDb(), { businessId }, async (trx) => ({
        order: await trx.selectFrom("orders").select(["items", "delivery_zone", "delivery_fee_kobo", "total_kobo", "status"]).where("id", "=", orderId).executeTakeFirst(),
        business: await trx.selectFrom("businesses").select("name").where("id", "=", businessId).executeTakeFirstOrThrow(),
      }))
    : null;
  if (!data?.order) {
    return (
      <main className="container narrow"><div className="card"><h1>Order not found</h1><p className="muted">Check the link, or ask the business to send it again.</p></div></main>
    );
  }
  const { order, business } = data;
  const items = (Array.isArray(order.items) ? order.items : []) as Item[];
  const discount = items.reduce((t, i) => t + i.unit_price_kobo * i.qty, 0) + Number(order.delivery_fee_kobo) - Number(order.total_kobo);
  return (
    <main className="container narrow">
      <div className="card stack">
        <p className="test-banner small">Demo checkout — no real money moves.</p>
        <h1>Pay {business.name}</h1>
        <ul className="plain">
          {items.map((i, n) => (
            <li key={n} className="row" style={{ justifyContent: "space-between" }}>
              <span>{i.qty} × {i.name}{i.variant ? ` (${i.variant})` : ""}</span>
              <span>{formatNaira(i.unit_price_kobo * i.qty)}</span>
            </li>
          ))}
          {order.delivery_zone && (
            <li className="row" style={{ justifyContent: "space-between" }}><span>Delivery · {order.delivery_zone}</span><span>{formatNaira(order.delivery_fee_kobo)}</span></li>
          )}
          {discount > 0 && <li className="row" style={{ justifyContent: "space-between" }}><span>Discount</span><span>−{formatNaira(discount)}</span></li>}
          <li className="row" style={{ justifyContent: "space-between" }}><strong>Total</strong><strong>{formatNaira(order.total_kobo)}</strong></li>
        </ul>
        {order.status === "pending_payment" ? (
          <PayButton orderId={orderId} label={`Pay ${formatNaira(order.total_kobo)} (demo)`} />
        ) : (
          <p className="notice">This order is {order.status === "paid" ? "paid ✅" : order.status.replace("_", " ")}. You can close this page.</p>
        )}
      </div>
    </main>
  );
}

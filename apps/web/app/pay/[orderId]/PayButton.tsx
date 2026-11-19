"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { payMockOrder } from "./actions";

export function PayButton({ orderId, label }: { orderId: string; label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="stack">
      <button type="button" disabled={pending} onClick={() => start(async () => { const r = await payMockOrder(orderId); if (r.error) setError(r.error); router.refresh(); })}>
        {pending ? "Paying…" : label}
      </button>
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}

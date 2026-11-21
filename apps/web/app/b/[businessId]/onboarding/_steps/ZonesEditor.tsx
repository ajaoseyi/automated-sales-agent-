"use client";
import { useState } from "react";
import { EditableTable, type Column } from "@/components/EditableTable";

export interface ZoneRow extends Record<string, unknown> {
  zone: string;
  fee: string;
  eta: string;
}

const COLUMNS: Column<ZoneRow>[] = [
  { key: "zone", label: "Area", placeholder: "e.g. Lagos Mainland", width: "36%", required: true },
  { key: "fee", label: "Fee", type: "money", placeholder: "2500", width: "20%", required: true },
  { key: "eta", label: "Delivery time", placeholder: "1–2 working days" },
];
const blank = (): ZoneRow => ({ zone: "", fee: "", eta: "" });

const toKobo = (s: string) => {
  const n = Number(s.replace(/[,₦\s]/g, ""));
  return Number.isFinite(n) && s.trim() ? Math.round(n * 100) : null;
};
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/** Delivery areas, plus a live preview of how the agent quotes a total. */
export function ZonesEditor({ initial, readOnly, agent, sample }: { initial: ZoneRow[]; readOnly: boolean; agent: string; sample: { name: string; priceKobo: number } | null }) {
  const [rows, setRows] = useState<ZoneRow[]>(initial.length ? initial : readOnly ? [] : [blank()]);
  const filled = rows.filter((r) => r.zone.trim());
  const z = filled.find((r) => toKobo(r.fee) !== null);
  const fee = z ? toKobo(z.fee)! : null;
  return (
    <>
      <section className="card">
        <div className="card-head">
          <div><h2>Delivery areas</h2><p>{agent} adds the fee to every order total, and quotes the delivery time.</p></div>
          <span className="chip chip-info">{filled.length} area{filled.length === 1 ? "" : "s"}</span>
        </div>
        <EditableTable columns={COLUMNS} rows={rows} onChange={setRows} newRow={blank} addLabel="Add area" emptyText="No delivery areas yet." readOnly={readOnly} />
      </section>
      {z && fee !== null && (
        <section className="card inline" aria-live="polite">
          <div className="stack-sm" style={{ flex: "1 1 320px", gap: 4 }}>
            <strong>Preview: how {agent} quotes it</strong>
            <span className="small muted">{sample ? `For a ${naira(sample.priceKobo)} ${sample.name} to ${z.zone}` : `For an order to ${z.zone}`}</span>
          </div>
          <p className="quote-preview">
            Delivery to {z.zone} is <b>{naira(fee)}</b>{z.eta.trim() ? `, ${z.eta.trim()}` : ""}.
            {sample && <> Your total is <b>{naira(sample.priceKobo + fee)}</b>.</>}
          </p>
        </section>
      )}
    </>
  );
}

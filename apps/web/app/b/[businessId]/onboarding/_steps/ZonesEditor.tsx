"use client";
import { useState } from "react";
import { EditableTable, type Column } from "@/components/EditableTable";

export interface ZoneRow extends Record<string, unknown> {
  zone: string;
  fee: string;
  eta: string;
}

const COLUMNS: Column<ZoneRow>[] = [
  { key: "zone", label: "Area", placeholder: "e.g. Lagos Mainland", width: "40%", required: true },
  { key: "fee", label: "Delivery fee", type: "money", placeholder: "2500", width: "22%", required: true },
  { key: "eta", label: "Delivery time", placeholder: "1–2 working days" },
];
const blank = (): ZoneRow => ({ zone: "", fee: "", eta: "" });

export function ZonesEditor({ initial, readOnly }: { initial: ZoneRow[]; readOnly: boolean }) {
  const [rows, setRows] = useState<ZoneRow[]>(initial.length ? initial : readOnly ? [] : [blank()]);
  return <EditableTable columns={COLUMNS} rows={rows} onChange={setRows} newRow={blank} addLabel="Add area" emptyText="No delivery areas yet." readOnly={readOnly} />;
}

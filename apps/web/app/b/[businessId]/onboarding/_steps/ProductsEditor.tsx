"use client";
import { useRef, useState } from "react";
import { EditableTable, type Column } from "@/components/EditableTable";
import { importProductsCsv, PRODUCTS_CSV_TEMPLATE, type CsvImport, type ProductDraft } from "@/lib/csv";

export type ProductRow = ProductDraft & { id?: string };

const COLUMNS: Column<ProductRow>[] = [
  { key: "name", label: "Product", placeholder: "e.g. Ankara Wrap Dress", width: "24%", required: true },
  { key: "variant", label: "Variant / sizes", placeholder: "S / M / L", width: "16%" },
  { key: "price", label: "Price", type: "money", placeholder: "28500", width: "14%", required: true },
  { key: "in_stock", label: "In stock", type: "checkbox", width: "8%" },
  { key: "description", label: "Description", type: "textarea", placeholder: "What the customer should know" },
];

const blank = (): ProductRow => ({ name: "", variant: "", price: "", in_stock: true, description: "" });

export function ProductsEditor({ initial, readOnly }: { initial: ProductRow[]; readOnly: boolean }) {
  const [rows, setRows] = useState<ProductRow[]>(initial.length ? initial : readOnly ? [] : [blank()]);
  const [preview, setPreview] = useState<(CsvImport & { file: string }) | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function onFile(f: File | undefined) {
    if (!f) return;
    if (fileRef.current) fileRef.current.value = "";
    if (f.size > 2 * 1024 * 1024) {
      setPreview({ file: f.name, rows: [], errors: [{ line: 0, message: "CSV files must be under 2 MB." }], missingColumns: [] });
      return;
    }
    setPreview({ file: f.name, ...importProductsCsv(await f.text()) });
  }

  function apply(mode: "append" | "replace") {
    if (!preview) return;
    const existing = mode === "replace" ? [] : rows.filter((r) => r.name || r.price);
    setRows([...existing, ...preview.rows]);
    setPreview(null);
  }

  const templateHref = "data:text/csv;charset=utf-8," + encodeURIComponent(PRODUCTS_CSV_TEMPLATE);

  return (
    <div className="stack">
      {!readOnly && (
        <div className="import-box">
          <div>
            <strong>Have a price list?</strong>
            <p className="muted small">
              Import a CSV with columns for name and price (variant, in stock and description are optional). In Excel or Google Sheets, use “Save as / Download → CSV”.
            </p>
          </div>
          <div className="row">
            <label className="button secondary file-button">
              Import CSV
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
            <a href={templateHref} download="products-template.csv" className="small">Download template</a>
          </div>
        </div>
      )}

      {preview && (
        <div className="preview" role="region" aria-label="CSV import preview">
          <strong>{preview.file}</strong>
          {preview.missingColumns.length > 0 ? (
            <p className="error">
              Couldn&apos;t find a {preview.missingColumns.join(" or ")} column. The first row must be headings, e.g. <code>name,price</code>.
            </p>
          ) : (
            <>
              <p>
                {preview.rows.length} product{preview.rows.length === 1 ? "" : "s"} ready to import
                {preview.errors.length ? `, ${preview.errors.length} row(s) skipped` : ""}.
              </p>
              {preview.errors.length > 0 && (
                <ul className="small error error-list">
                  {preview.errors.slice(0, 8).map((e, i) => <li key={i}>{e.line ? `Line ${e.line}: ` : ""}{e.message}</li>)}
                  {preview.errors.length > 8 && <li>…and {preview.errors.length - 8} more</li>}
                </ul>
              )}
              {preview.rows.length > 0 && (
                <ul className="small preview-list">
                  {preview.rows.slice(0, 5).map((r, i) => (
                    <li key={i}>{r.name}{r.variant ? ` (${r.variant})` : ""} — ₦{r.price}{r.in_stock ? "" : " · out of stock"}</li>
                  ))}
                  {preview.rows.length > 5 && <li className="muted">…and {preview.rows.length - 5} more</li>}
                </ul>
              )}
            </>
          )}
          <div className="row">
            {preview.rows.length > 0 && <button type="button" onClick={() => apply("append")}>Add to list</button>}
            {preview.rows.length > 0 && rows.some((r) => r.name) && (
              <button type="button" className="secondary" onClick={() => apply("replace")}>Replace list</button>
            )}
            <button type="button" className="secondary" onClick={() => setPreview(null)}>Cancel</button>
          </div>
          <p className="muted small">Imported rows aren&apos;t saved until you press “Save &amp; continue”.</p>
        </div>
      )}

      <EditableTable columns={COLUMNS} rows={rows} onChange={setRows} newRow={blank} addLabel="Add product" emptyText="No products yet." readOnly={readOnly} />
    </div>
  );
}

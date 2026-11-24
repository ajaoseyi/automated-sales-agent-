"use client";
import { useEffect, useRef, useState } from "react";
import { EditableTable, type Column } from "@/components/EditableTable";
import { FileText } from "@/components/icons";
import { ProductPhotoCell, useProductPhotos, MAX_PHOTO_MB } from "./ProductPhotos";
import { importProductsCsv, PRODUCTS_CSV_TEMPLATE, type CsvImport, type ProductDraft } from "@/lib/csv";

export type ProductRow = ProductDraft & { id?: string };

const COLUMNS: Column<ProductRow>[] = [
  { key: "name", label: "Product", placeholder: "e.g. Ankara Wrap Dress", width: "20%", required: true, strong: true },
  { key: "variant", label: "Variants / sizes", placeholder: "S / M / L", width: "13%" },
  { key: "price", label: "Price", type: "money", placeholder: "28500", width: "14%", required: true },
  { key: "in_stock", label: "In stock", type: "checkbox", width: "8%" },
  { key: "description", label: "Description", type: "textarea", placeholder: "What the customer should know" },
];

const blank = (): ProductRow => ({ name: "", variant: "", price: "", in_stock: true, description: "" });

export function ProductsEditor({
  initial,
  readOnly,
  agent,
  businessId,
  images,
  justAdded = 0,
}: {
  initial: ProductRow[];
  readOnly: boolean;
  agent: string;
  businessId: string;
  /** Saved photo ids per product id; refreshed from the server after each upload. */
  images: Record<string, string[]>;
  /** > 0 when a save just added products and sent the owner back here to add their photos. */
  justAdded?: number;
}) {
  const photos = useProductPhotos(businessId);
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (justAdded > 0) cardRef.current?.scrollIntoView({ block: "start" });
  }, [justAdded]);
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

  const count = rows.filter((r) => r.name.trim()).length;
  const withoutPhotos = rows.filter((r) => r.id && !images[r.id]?.length).length;

  return (
    <>
      {!readOnly && (
        <section className="card inline import-box">
          <div>
            <span className="icon-tile" aria-hidden><FileText /></span>
            <div className="stack-sm" style={{ gap: 2 }}>
              <strong>Have a price list already?</strong>
              <p>Import a CSV with name and price. Variant, stock and description are optional. In Excel or Google Sheets, use “Download → CSV”.</p>
            </div>
          </div>
          <div className="row">
            <a href={templateHref} download="products-template.csv" className="small" style={{ fontWeight: 600 }}>Download template</a>
            <label className="button secondary small-button file-button">
              Import CSV
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
          </div>
        </section>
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
                    <li key={i}>{r.name}{r.variant ? ` (${r.variant})` : ""} · <span className="mono">₦{r.price}</span>{r.in_stock ? "" : " · out of stock"}</li>
                  ))}
                  {preview.rows.length > 5 && <li className="muted">…and {preview.rows.length - 5} more</li>}
                </ul>
              )}
            </>
          )}
          <div className="row">
            {preview.rows.length > 0 && <button type="button" className="small-button" onClick={() => apply("append")}>Add to list</button>}
            {preview.rows.length > 0 && rows.some((r) => r.name) && (
              <button type="button" className="secondary small-button" onClick={() => apply("replace")}>Replace list</button>
            )}
            <button type="button" className="text small-button" onClick={() => setPreview(null)}>Cancel</button>
          </div>
          <p className="hint">Imported rows aren&apos;t saved until you press “Save &amp; continue”.</p>
        </div>
      )}

      <section ref={cardRef} className="card products-card">
        {justAdded > 0 && (
          <p className="notice ok" role="status">
            Saved {justAdded} new product{justAdded === 1 ? "" : "s"}. Add photos in the table so {agent} can show them to customers, then continue to Delivery.
          </p>
        )}
        <div className="card-head">
          <div>
            <h2>Your products</h2>
            <p>{agent} only quotes prices from this list, never guesses. Photos are sent on WhatsApp when a customer asks to see a product (JPG or PNG, up to {MAX_PHOTO_MB} MB each).</p>
          </div>
          <span className="row" style={{ gap: 8 }}>
            <span className="chip chip-info">{count} product{count === 1 ? "" : "s"}</span>
            {withoutPhotos > 0 && <span className="chip chip-warn">{withoutPhotos} without photos</span>}
          </span>
        </div>
        {photos.busy && <p className="small muted" role="status" aria-live="polite">{photos.busy}</p>}
        {photos.errors.length > 0 && (
          <ul className="error small error-list" role="alert">
            {photos.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}
        <EditableTable
          columns={COLUMNS}
          rows={rows}
          onChange={setRows}
          newRow={blank}
          addLabel="Add product"
          emptyText="No products yet."
          readOnly={readOnly}
          extra={{
            label: "Photos",
            width: "17%",
            render: (r) => (
              <ProductPhotoCell businessId={businessId} productId={r.id} name={r.name} imageIds={r.id ? images[r.id] ?? [] : []} readOnly={readOnly} photos={photos} />
            ),
          }}
        />
      </section>
    </>
  );
}

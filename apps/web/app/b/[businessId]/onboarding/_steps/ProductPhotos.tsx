"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteProductImage } from "../actions";

export interface ProductPhotoItem {
  id: string;
  name: string;
  variant: string | null;
  imageIds: string[];
}

const MAX_MB = 5;

/**
 * Photos per saved product. Uploads go straight to the API (separate from the
 * step's Save). The agent sends these when a customer asks to see something.
 *
 * `justAdded` > 0 means the owner just saved new products and was sent back
 * here: scroll to this panel, say why, and offer the way on to the next step.
 */
export function ProductPhotos({
  businessId,
  products,
  readOnly,
  justAdded = 0,
  continueHref,
  agent = "Your agent",
}: {
  agent?: string;
  businessId: string;
  products: ProductPhotoItem[];
  readOnly: boolean;
  justAdded?: number;
  continueHref?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [, startTransition] = useTransition();
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (justAdded > 0) ref.current?.scrollIntoView({ block: "start" });
  }, [justAdded]);

  const missing = products.filter((p) => p.imageIds.length === 0).length;

  async function upload(p: ProductPhotoItem, files: FileList | null, input: HTMLInputElement) {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const errs: string[] = [];
    for (const f of list) {
      if (f.size > MAX_MB * 1024 * 1024) {
        errs.push(`${f.name}: larger than ${MAX_MB} MB.`);
        continue;
      }
      setBusy(`Uploading ${f.name}…`);
      const body = new FormData();
      body.append("file", f);
      try {
        const r = await fetch(`/api/b/${businessId}/products/${p.id}/images`, { method: "POST", body });
        if (!r.ok) {
          const j = (await r.json().catch(() => ({}))) as { error?: string };
          errs.push(`${f.name}: ${j.error ?? `upload failed (${r.status})`}`);
        }
      } catch {
        errs.push(`${f.name}: network error.`);
      }
    }
    input.value = "";
    setBusy(null);
    setErrors(errs);
    startTransition(() => router.refresh());
  }

  async function remove(imageId: string) {
    if (!confirm("Delete this photo?")) return;
    setBusy("Deleting photo…");
    const res = await deleteProductImage(businessId, imageId);
    setBusy(null);
    setErrors(res.error ? [res.error] : []);
    startTransition(() => router.refresh());
  }

  return (
    <section ref={ref} className="card product-photos" aria-labelledby="product-photos-heading">
      {justAdded > 0 && (
        <p className="notice ok" role="status">
          Saved {justAdded} new product{justAdded === 1 ? "" : "s"}. Add photos so {agent} can show them to customers, then continue to Delivery.
        </p>
      )}
      <div className="card-head">
        <div>
          <h2 id="product-photos-heading">Product photos</h2>
          <p>{agent} sends these on WhatsApp when a customer asks to see a product. JPG or PNG, up to {MAX_MB} MB each.</p>
        </div>
        {products.length > 0 && <span className={`chip ${missing ? "chip-warn" : "chip-ok"}`}>{missing ? `${missing} without photos` : "All have photos"}</span>}
      </div>
      {busy && <p className="small muted" role="status" aria-live="polite">{busy}</p>}
      {errors.length > 0 && (
        <ul className="error small error-list" role="alert">
          {errors.map((e, i) => <li key={i}>{e}</li>)}
        </ul>
      )}
      {products.length === 0 ? (
        <p className="empty">Save your list first. You&apos;ll come straight back here to add photos.</p>
      ) : (
        <ul className="photo-list">
          {products.map((p) => (
            <li key={p.id} className="photo-row">
              <div>
                <strong>{p.name}</strong>
                {p.variant && <span className="muted small"> · {p.variant}</span>}
                <span className="muted small"> · {p.imageIds.length ? `${p.imageIds.length} photo${p.imageIds.length === 1 ? "" : "s"}` : "no photos"}</span>
              </div>
              <div className="thumbs">
                {p.imageIds.map((id) => (
                  <figure key={id} className="thumb">
                    {/* eslint-disable-next-line @next/next/no-img-element -- private, decrypted per request */}
                    <img src={`/api/b/${businessId}/product-images/${id}`} alt={`${p.name} photo`} loading="lazy" />
                    {!readOnly && (
                      <button type="button" className="thumb-remove" aria-label={`Delete ${p.name} photo`} onClick={() => remove(id)} disabled={!!busy}>
                        ×
                      </button>
                    )}
                  </figure>
                ))}
                {!readOnly && (
                  <label className="thumb thumb-add" aria-disabled={!!busy}>
                    <span aria-hidden>+</span>
                    <span className="sr-only">Add photos of {p.name}</span>
                    <input type="file" multiple accept=".jpg,.jpeg,.png,image/jpeg,image/png" className="sr-only" disabled={!!busy} onChange={(e) => upload(p, e.target.files, e.target)} />
                  </label>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {continueHref && products.length > 0 && (
        <div className="step-actions">
          <span className="muted small">{missing === 0 ? "Every product has a photo." : `You can add the rest later.`}</span>
          <Link href={continueHref} className="button" aria-disabled={!!busy}>Continue to Delivery</Link>
        </div>
      )}
    </section>
  );
}

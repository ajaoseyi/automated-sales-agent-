"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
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
 */
export function ProductPhotos({ businessId, products, readOnly }: { businessId: string; products: ProductPhotoItem[]; readOnly: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [, startTransition] = useTransition();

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
    <section className="stack product-photos" aria-labelledby="product-photos-heading">
      <div>
        <h2 id="product-photos-heading">Product photos</h2>
        <p className="muted small">
          The agent sends these on WhatsApp when a customer asks to see a product. JPG or PNG, up to {MAX_MB} MB each. New products appear here once the list is saved.
        </p>
      </div>
      <p className="small" role="status" aria-live="polite">{busy}</p>
      {errors.length > 0 && (
        <ul className="error small error-list" role="alert">
          {errors.map((e, i) => <li key={i}>{e}</li>)}
        </ul>
      )}
      {products.length === 0 ? (
        <p className="muted empty">Save your product list first, then add photos here.</p>
      ) : (
        <ul className="plain photo-list">
          {products.map((p) => (
            <li key={p.id} className="photo-row">
              <div className="photo-row-head">
                <strong>{p.name}</strong>
                {p.variant && <span className="muted small"> {p.variant}</span>}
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
    </section>
  );
}

"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteProductImage } from "../actions";

export const MAX_PHOTO_MB = 5;

/**
 * Photo uploads for saved products, shared by every row of the products table.
 * Uploads go straight to the API (separate from the step's Save); a router
 * refresh then brings the new image ids back in as props. The table's unsaved
 * edits live in client state, so the refresh doesn't lose them.
 */
export function useProductPhotos(businessId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [, startTransition] = useTransition();

  async function upload(productId: string, files: FileList | null, input: HTMLInputElement) {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const errs: string[] = [];
    for (const f of list) {
      if (f.size > MAX_PHOTO_MB * 1024 * 1024) {
        errs.push(`${f.name}: larger than ${MAX_PHOTO_MB} MB.`);
        continue;
      }
      setBusy(`Uploading ${f.name}…`);
      const body = new FormData();
      body.append("file", f);
      try {
        const r = await fetch(`/api/b/${businessId}/products/${productId}/images`, { method: "POST", body });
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

  return { busy, errors, upload, remove };
}

/** Thumbnails + add tile for one product, rendered inside its table row. */
export function ProductPhotoCell({
  businessId,
  productId,
  name,
  imageIds,
  readOnly,
  photos,
}: {
  businessId: string;
  /** Undefined for a row that hasn't been saved yet: photos need a product id. */
  productId?: string;
  name: string;
  imageIds: string[];
  readOnly: boolean;
  photos: ReturnType<typeof useProductPhotos>;
}) {
  if (!productId) return readOnly ? null : <p className="hint">Save to add photos</p>;
  const label = name || "this product";
  if (readOnly && !imageIds.length) return <span className="muted small">No photos</span>;
  return (
    <div className="thumbs">
      {imageIds.map((id) => (
        <figure key={id} className="thumb">
          {/* eslint-disable-next-line @next/next/no-img-element -- private, decrypted per request */}
          <img src={`/api/b/${businessId}/product-images/${id}`} alt={`${label} photo`} loading="lazy" />
          {!readOnly && (
            <button type="button" className="thumb-remove" aria-label={`Delete ${label} photo`} onClick={() => photos.remove(id)} disabled={!!photos.busy}>
              ×
            </button>
          )}
        </figure>
      ))}
      {!readOnly && (
        <label className="thumb thumb-add" aria-disabled={!!photos.busy} title={`Add photos of ${label}`}>
          <span aria-hidden>+</span>
          <span className="sr-only">Add photos of {label}</span>
          <input
            type="file"
            multiple
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            className="sr-only"
            disabled={!!photos.busy}
            onChange={(e) => photos.upload(productId, e.target.files, e.target)}
          />
        </label>
      )}
    </div>
  );
}

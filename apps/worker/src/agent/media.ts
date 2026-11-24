import { sql, type Tx } from "@sa/db";
import { repoRoot } from "@sa/db/env";
import { decryptFile, parseMasterKey, storeFromEnv, unwrapDataKey, type BlobStore } from "@sa/storage";
import { uploadMedia } from "@sa/whatsapp";

/**
 * WhatsApp media ids for the owner's product photos. A photo is decrypted and
 * uploaded to WhatsApp the first time it's sent from a number, then the id is
 * reused. Meta keeps media for 30 days; ids older than MEDIA_TTL_DAYS are
 * refreshed.
 */
const MEDIA_TTL_DAYS = 25;

let store: BlobStore | undefined;
const blobStore = () => (store ??= storeFromEnv(process.env, repoRoot()));

export interface StoredPhoto {
  id: string;
  storagePath: string;
  mimeType: string;
  /** Cached id, if still fresh for this number. */
  mediaId: string | null;
}

export async function loadStoredPhotos(trx: Tx, ids: string[], phoneNumberId: string): Promise<Map<string, StoredPhoto>> {
  if (!ids.length) return new Map();
  const rows = await trx
    .selectFrom("product_images")
    .select([
      "id",
      "storage_path",
      "mime_type",
      sql<string | null>`case when wa_media_phone_number_id = ${phoneNumberId}
        and wa_media_uploaded_at > now() - make_interval(days => ${MEDIA_TTL_DAYS}) then wa_media_id end`.as("media_id"),
    ])
    .where("id", "in", ids)
    .execute();
  return new Map(rows.map((r) => [r.id, { id: r.id, storagePath: r.storage_path, mimeType: r.mime_type, mediaId: r.media_id }]));
}

/** Decrypt a stored photo. The business's data key is unwrapped in memory only. */
export async function readStoredPhoto(trx: Tx, businessId: string, storagePath: string): Promise<Buffer> {
  if (!storagePath.startsWith(businessId + "/")) throw new Error("storage key belongs to another business");
  const row = await trx.selectFrom("businesses").select("data_key_encrypted").where("id", "=", businessId).executeTakeFirstOrThrow();
  if (!row.data_key_encrypted) throw new Error("business has no data key");
  const key = unwrapDataKey(parseMasterKey(process.env.STORAGE_MASTER_KEY), row.data_key_encrypted, businessId);
  return decryptFile(key, businessId, await blobStore().get(storagePath));
}

/** Media id for a photo: cached, or freshly uploaded and cached. */
export async function mediaIdFor(
  tx: <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>,
  businessId: string,
  phoneNumberId: string,
  photo: StoredPhoto,
  accessToken?: string,
): Promise<string> {
  if (photo.mediaId) return photo.mediaId;
  const bytes = await tx((trx) => readStoredPhoto(trx, businessId, photo.storagePath));
  const mediaId = await uploadMedia({ phoneNumberId, accessToken, bytes, mimeType: photo.mimeType, filename: photo.mimeType === "image/png" ? "photo.png" : "photo.jpg" });
  await tx((trx) =>
    trx
      .updateTable("product_images")
      .set({ wa_media_id: mediaId, wa_media_phone_number_id: phoneNumberId, wa_media_uploaded_at: sql`now()` })
      .where("id", "=", photo.id)
      .execute(),
  );
  return mediaId;
}

import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Tx } from "@sa/db";
import { decryptFile, encryptFile, newDataKey, parseMasterKey, storeFromEnv, unwrapDataKey, type BlobStore } from "@sa/storage";

const g = globalThis as unknown as { __saStore?: BlobStore };
export const blobStore = () => (g.__saStore ??= storeFromEnv(process.env));

/**
 * The business's plain data key (memory only). Created and wrapped with the
 * master key on first use. Runs inside tenant(): RLS limits it to this business,
 * and only owner/admin can write businesses.
 */
async function dataKey(trx: Tx, businessId: string): Promise<Buffer> {
  const master = parseMasterKey(process.env.STORAGE_MASTER_KEY);
  const row = await trx.selectFrom("businesses").select("data_key_encrypted").where("id", "=", businessId).executeTakeFirstOrThrow();
  if (row.data_key_encrypted) return unwrapDataKey(master, row.data_key_encrypted, businessId);
  const fresh = newDataKey(master, businessId);
  // Only set it if still empty, so two concurrent first uploads agree on one key.
  await trx.updateTable("businesses").set({ data_key_encrypted: fresh.wrapped, updated_at: sql`now()` }).where("id", "=", businessId).where("data_key_encrypted", "is", null).execute();
  const again = await trx.selectFrom("businesses").select("data_key_encrypted").where("id", "=", businessId).executeTakeFirstOrThrow();
  return unwrapDataKey(master, again.data_key_encrypted!, businessId);
}

/** Encrypt and store a file. Returns its storage key ("<businessId>/<uuid>"). */
export async function putEncrypted(trx: Tx, businessId: string, plain: Buffer): Promise<string> {
  const key = `${businessId}/${randomUUID()}`;
  await blobStore().put(key, encryptFile(await dataKey(trx, businessId), businessId, plain));
  return key;
}

export async function getDecrypted(trx: Tx, businessId: string, storageKey: string): Promise<Buffer> {
  if (!storageKey.startsWith(businessId + "/")) throw new Error("storage key belongs to another business");
  return decryptFile(await dataKey(trx, businessId), businessId, await blobStore().get(storageKey));
}

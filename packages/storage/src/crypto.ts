import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Envelope encryption.
 * - Each business has a random 256-bit data key.
 * - The data key is stored in businesses.data_key_encrypted, wrapped (AES-256-GCM)
 *   with STORAGE_MASTER_KEY, which only lives in env.
 * - Files are encrypted with the data key (AES-256-GCM). The business id is bound
 *   in as associated data, so a blob copied to another business won't decrypt.
 *
 * Sealed format: [version=1][iv 12][tag 16][ciphertext]
 */
const VERSION = 1;
const IV = 12;
const TAG = 16;

export function parseMasterKey(raw: string | undefined): Buffer {
  if (!raw) throw new Error("STORAGE_MASTER_KEY is not set (32 bytes, as 64 hex chars or base64)");
  const v = raw.trim();
  const key = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, "hex") : Buffer.from(v, "base64");
  if (key.length !== 32) throw new Error("STORAGE_MASTER_KEY must decode to exactly 32 bytes");
  return key;
}

export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
}

export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  if (sealed.length < 1 + IV + TAG || sealed[0] !== VERSION) throw new Error("unrecognised encrypted blob");
  const iv = sealed.subarray(1, 1 + IV);
  const tag = sealed.subarray(1 + IV, 1 + IV + TAG);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(sealed.subarray(1 + IV + TAG)), d.final()]);
}

/** New random data key, returned plain (keep in memory only) and wrapped (store in DB). */
export function newDataKey(master: Buffer, businessId: string): { plain: Buffer; wrapped: Buffer } {
  const plain = randomBytes(32);
  return { plain, wrapped: seal(master, plain, `datakey:${businessId}`) };
}

export function unwrapDataKey(master: Buffer, wrapped: Buffer, businessId: string): Buffer {
  return open(master, wrapped, `datakey:${businessId}`);
}

export const encryptFile = (dataKey: Buffer, businessId: string, plain: Buffer) => seal(dataKey, plain, `file:${businessId}`);
export const decryptFile = (dataKey: Buffer, businessId: string, sealed: Buffer) => open(dataKey, sealed, `file:${businessId}`);

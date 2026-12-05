import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

/**
 * Web Push with no dependency: VAPID (RFC 8292) to identify us to the push
 * service, and aes128gcm payload encryption (RFC 8188 + RFC 8291) so only the
 * subscribed browser can read the message. Works with Chrome/FCM, Firefox,
 * Edge and Safari (iOS 16.4+ home-screen apps).
 *
 * Env:
 *   VAPID_PUBLIC_KEY   base64url, 65-byte uncompressed P-256 point (also given to browsers)
 *   VAPID_PRIVATE_KEY  base64url, 32-byte P-256 private scalar
 *   VAPID_SUBJECT      mailto: or https: contact for push services
 * Generate a pair with: corepack pnpm --filter @sa/worker vapid-keys
 */

export interface PushTarget {
  endpoint: string;
  /** Browser's public key (base64url, 65 bytes). */
  p256dh: string;
  /** Browser's auth secret (base64url, 16 bytes). */
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");
const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

export function vapidFromEnv(): VapidKeys | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: process.env.VAPID_SUBJECT?.trim() || "mailto:alerts@example.com" };
}

/** Signed VAPID JWT for one push service origin, valid 12 hours. */
export function vapidJwt(audience: string, keys: VapidKeys, now = Date.now()): string {
  const pub = fromB64u(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 key (base64url)");
  const key = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: "jwk",
  });
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${b64u(sig)}`;
}

/**
 * Encrypt a payload for one subscription (RFC 8291, single aes128gcm record).
 * `salt` and `serverKeys` are only passed by tests.
 */
export function encryptPayload(
  target: Pick<PushTarget, "p256dh" | "auth">,
  plaintext: Buffer,
  opts: { salt?: Buffer; serverKeys?: { privateKey: Buffer } } = {},
): Buffer {
  const uaPublic = fromB64u(target.p256dh);
  const authSecret = fromB64u(target.auth);
  if (uaPublic.length !== 65) throw new Error("bad p256dh key");
  if (authSecret.length < 16) throw new Error("bad auth secret");

  const ecdh = createECDH("prime256v1");
  if (opts.serverKeys) ecdh.setPrivateKey(opts.serverKeys.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  // RFC 8291 §3.4: combine the ECDH secret with the auth secret.
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);

  // RFC 8188: content encryption key and nonce from a random salt.
  const salt = opts.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // One record: payload, then the 0x02 "last record" delimiter.
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export interface PushMessage {
  title: string;
  body: string;
  /** Page to open when the notification is tapped (same origin). */
  url: string;
  /** Same tag = replaces the earlier notification for that chat instead of stacking. */
  tag: string;
}

export type PushResult = { ok: true } | { ok: false; gone: boolean; status: number; error: string };

/** Payloads must stay under ~4 KB once encrypted; keep the text short. */
export function payloadFor(m: PushMessage): Buffer {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return Buffer.from(JSON.stringify({ title: clip(m.title, 80), body: clip(m.body, 300), url: m.url, tag: m.tag }));
}

export async function sendPush(target: PushTarget, message: PushMessage, keys: VapidKeys, opts: { ttlSeconds?: number; timeoutMs?: number } = {}): Promise<PushResult> {
  let url: URL;
  try {
    url = new URL(target.endpoint);
    if (url.protocol !== "https:") throw new Error("not https");
  } catch {
    return { ok: false, gone: true, status: 0, error: "invalid endpoint" };
  }
  const body = encryptPayload(target, payloadFor(message));
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `vapid t=${vapidJwt(url.origin, keys)}, k=${keys.publicKey}`,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(opts.ttlSeconds ?? 6 * 3600),
        urgency: "high",
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (res.ok) return { ok: true };
    const text = (await res.text().catch(() => "")).slice(0, 200);
    // 404/410: the browser dropped the subscription (uninstalled, permission revoked).
    return { ok: false, gone: res.status === 404 || res.status === 410, status: res.status, error: text || res.statusText };
  } catch (e) {
    return { ok: false, gone: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptPayload, generateVapidKeys, payloadFor, vapidJwt } from "../src/push/webpush";
import { wantsPush } from "../src/push/notify";

const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();

/** What a browser does with an aes128gcm push body (RFC 8291), independent of the sender code. */
function browserDecrypt(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(uaPrivate);
  const secret = ecdh.computeSecret(asPublic);
  const ikm = hmac(hmac(authSecret, secret), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const plain = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  expect(plain.at(-1)).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1);
}

describe("web push encryption", () => {
  it("produces a body the browser can decrypt", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const auth = randomBytes(16);
    const payload = payloadFor({ title: "Amaka", body: "Is it still available?", url: "/b/x/inbox/y", tag: "chat-y" });
    const body = encryptPayload({ p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") }, payload);
    const plain = browserDecrypt(body, ua.getPrivateKey(), ua.getPublicKey(), auth);
    expect(JSON.parse(plain.toString())).toEqual({ title: "Amaka", body: "Is it still available?", url: "/b/x/inbox/y", tag: "chat-y" });
  });

  it("uses a fresh key and salt every time", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const t = { p256dh: ua.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
    const a = encryptPayload(t, Buffer.from("x"));
    const b = encryptPayload(t, Buffer.from("x"));
    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
  });

  it("keeps payloads short", () => {
    const p = JSON.parse(payloadFor({ title: "t".repeat(500), body: "b".repeat(5000), url: "/", tag: "x" }).toString());
    expect(p.title.length).toBe(80);
    expect(p.body.length).toBe(300);
  });
});

describe("VAPID", () => {
  it("signs an ES256 JWT for the push service origin that verifies with the public key", () => {
    const k = { ...generateVapidKeys(), subject: "mailto:ops@example.com" };
    const jwt = vapidJwt("https://fcm.googleapis.com", k, Date.UTC(2026, 10, 24));
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
    expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "mailto:ops@example.com" });
    expect(claims.exp - Date.UTC(2026, 10, 24) / 1000).toBe(12 * 3600);
    const pub = Buffer.from(k.publicKey, "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"))).toBe(true);
  });
});

describe("who gets a push", () => {
  it("sends handoffs to every device, whatever its setting", () => {
    for (const l of ["handoffs", "mine", "all"] as const) expect(wantsPush(l, "handoff", false)).toBe(true);
  });
  it("sends customer messages by setting", () => {
    expect(wantsPush("handoffs", "message", true)).toBe(false);
    expect(wantsPush("mine", "message", true)).toBe(true);
    expect(wantsPush("mine", "message", false)).toBe(false);
    expect(wantsPush("all", "message", false)).toBe(true);
  });
});

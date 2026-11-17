import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { classifyUpload, decryptFile, encryptFile, localStore, newDataKey, parseMasterKey, unwrapDataKey } from "../src";

const master = randomBytes(32);
const biz = randomUUID();

describe("envelope encryption", () => {
  it("round-trips a file through a wrapped data key", () => {
    const { plain, wrapped } = newDataKey(master, biz);
    const sealed = encryptFile(plain, biz, Buffer.from("return policy: 3 days"));
    const key = unwrapDataKey(master, wrapped, biz);
    expect(decryptFile(key, biz, sealed).toString()).toBe("return policy: 3 days");
    expect(sealed.includes(Buffer.from("return policy"))).toBe(false);
  });

  it("fails with the wrong master key", () => {
    const { wrapped } = newDataKey(master, biz);
    expect(() => unwrapDataKey(randomBytes(32), wrapped, biz)).toThrow();
  });

  it("won't decrypt a file under another business id", () => {
    const { plain } = newDataKey(master, biz);
    const sealed = encryptFile(plain, biz, Buffer.from("secret"));
    expect(() => decryptFile(plain, randomUUID(), sealed)).toThrow();
  });

  it("detects tampering", () => {
    const { plain } = newDataKey(master, biz);
    const sealed = encryptFile(plain, biz, Buffer.from("secret"));
    sealed[sealed.length - 1]! ^= 1;
    expect(() => decryptFile(plain, biz, sealed)).toThrow();
  });

  it("parses hex and base64 master keys and rejects bad ones", () => {
    const k = randomBytes(32);
    expect(parseMasterKey(k.toString("hex")).equals(k)).toBe(true);
    expect(parseMasterKey(k.toString("base64")).equals(k)).toBe(true);
    expect(() => parseMasterKey("short")).toThrow();
    expect(() => parseMasterKey(undefined)).toThrow();
  });
});

describe("local store", () => {
  let dir = "";
  afterAll(() => dir && rm(dir, { recursive: true, force: true }));

  it("puts, gets and deletes under business/uuid keys only", async () => {
    dir = await mkdtemp(join(tmpdir(), "sa-store-"));
    const store = localStore(dir);
    const key = `${biz}/${randomUUID()}`;
    await store.put(key, Buffer.from("x"));
    expect((await store.get(key)).toString()).toBe("x");
    expect(await readdir(join(dir, biz))).toHaveLength(1);
    await store.delete(key);
    expect(await readdir(join(dir, biz))).toHaveLength(0);
    await expect(store.put("../../etc/passwd", Buffer.from("x"))).rejects.toThrow("invalid storage key");
    await expect(store.put(`${biz}/../x`, Buffer.from("x"))).rejects.toThrow("invalid storage key");
  });
});

describe("upload classification", () => {
  const max = { maxBytes: 1024 * 1024 };
  it("accepts real files by signature", () => {
    expect(classifyUpload("menu.pdf", Buffer.from("%PDF-1.7 ..."), max)).toMatchObject({ ok: true, type: "pdf" });
    expect(classifyUpload("rules.txt", Buffer.from("We refund within 3 days."), max)).toMatchObject({ ok: true, type: "txt" });
    expect(classifyUpload("p.PNG", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), max)).toMatchObject({ ok: true, type: "image" });
  });

  it("detects WhatsApp exports", async () => {
    const chat = await readFile(new URL("../../db/src/seed/fixtures/whatsapp-chat-1.txt", import.meta.url));
    expect(classifyUpload("chat.txt", chat, max)).toMatchObject({ ok: true, type: "whatsapp" });
  });

  it("rejects disguised, unsupported, empty and oversized files", () => {
    expect(classifyUpload("fake.pdf", Buffer.from("MZ\x90\x00 exe"), max)).toMatchObject({ ok: false });
    expect(classifyUpload("bin.txt", Buffer.from([0x41, 0x00, 0x42]), max)).toMatchObject({ ok: false });
    expect(classifyUpload("run.exe", Buffer.from("MZ"), max)).toMatchObject({ ok: false });
    expect(classifyUpload("a.txt", Buffer.alloc(0), max)).toMatchObject({ ok: false });
    expect(classifyUpload("a.txt", Buffer.alloc(2 * 1024 * 1024, 0x41), max)).toMatchObject({ ok: false });
  });
});

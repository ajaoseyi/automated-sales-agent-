import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/** Raw blob store. Callers only ever hand it encrypted bytes. */
export interface BlobStore {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const SAFE_KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;
export function assertKey(key: string) {
  if (!SAFE_KEY.test(key)) throw new Error("invalid storage key");
}

export function localStore(root: string): BlobStore {
  const base = resolve(root);
  const path = (key: string) => {
    assertKey(key);
    const p = resolve(base, ...key.split("/"));
    if (!p.startsWith(base + sep)) throw new Error("invalid storage key");
    return p;
  };
  return {
    async put(key, body) {
      const p = path(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, body, { mode: 0o600 });
    },
    get: (key) => readFile(path(key)),
    delete: (key) => rm(path(key), { force: true }),
  };
}

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Cloudflare R2 (or any S3-compatible store). The SDK loads only when this driver is used. */
export function s3Store(cfg: S3Config): BlobStore {
  const client = import("@aws-sdk/client-s3").then((m) => ({
    m,
    c: new m.S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    }),
  }));
  return {
    async put(key, body) {
      assertKey(key);
      const { m, c } = await client;
      await c.send(new m.PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: "application/octet-stream" }));
    },
    async get(key) {
      assertKey(key);
      const { m, c } = await client;
      const r = await c.send(new m.GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    },
    async delete(key) {
      assertKey(key);
      const { m, c } = await client;
      await c.send(new m.DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
    },
  };
}

/** Pick the driver from env. Local is for dev/test only. */
export function storeFromEnv(env: NodeJS.ProcessEnv = process.env, repoRoot = process.cwd()): BlobStore {
  const driver = env.STORAGE_DRIVER ?? "local";
  if (driver === "local") {
    // Production refuses local disk unless explicitly opted in: only safe when web
    // and worker share one host and one persistent directory (the single VPS setup).
    if (env.NODE_ENV === "production" && !(env.STORAGE_LOCAL_IN_PRODUCTION === "true" && env.STORAGE_LOCAL_DIR)) {
      throw new Error("STORAGE_DRIVER=local is not allowed in production (set STORAGE_LOCAL_IN_PRODUCTION=true and STORAGE_LOCAL_DIR on a single-host deploy)");
    }
    return localStore(env.STORAGE_LOCAL_DIR ?? join(repoRoot, ".data", "storage"));
  }
  if (driver === "s3") {
    const need = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;
    const missing = need.filter((k) => !env[k]);
    if (missing.length) throw new Error(`STORAGE_DRIVER=s3 needs ${missing.join(", ")}`);
    return s3Store({
      endpoint: env.S3_ENDPOINT!,
      region: env.S3_REGION || "auto",
      bucket: env.S3_BUCKET!,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    });
  }
  throw new Error(`unknown STORAGE_DRIVER "${driver}"`);
}

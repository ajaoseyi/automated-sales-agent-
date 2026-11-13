import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { config } from "dotenv";

/** Find the monorepo root (directory holding pnpm-workspace.yaml). */
export function repoRoot(start = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(start);
    dir = up;
  }
}

let loaded = false;
/** Load .env.local then .env from the repo root (no-op on the VPS, where systemd injects env). */
export function loadEnv() {
  if (loaded) return;
  loaded = true;
  const root = repoRoot();
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (existsSync(p)) config({ path: p, quiet: true });
  }
}

export function requireEnv(name: string): string {
  loadEnv();
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name} (see .env.example)`);
  return v;
}

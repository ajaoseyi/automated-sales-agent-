import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { config as loadDotenv } from "dotenv";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Dev/build only: load the repo-root .env.local. In production systemd injects
// env from /etc/sales-agent/app.env; nothing reads env files at runtime, so no
// secrets file is ever traced into the standalone build.
for (const f of [".env.local", ".env"]) {
  const p = join(root, f);
  if (existsSync(p)) loadDotenv({ path: p, quiet: true });
}
// Local (dev-only) encrypted file store lives at the repo root, not under apps/web.
process.env.STORAGE_LOCAL_DIR ??= join(root, ".data", "storage");

const config: NextConfig = {
  // Small self-contained build for the VPS (no dev deps / build caches on the server).
  output: "standalone",
  outputFileTracingRoot: root,
  transpilePackages: ["@sa/db", "@sa/llm", "@sa/mcp", "@sa/storage", "@sa/whatsapp"],
  serverExternalPackages: ["pg", "pg-boss", "@aws-sdk/client-s3", "@modelcontextprotocol/sdk"],
  poweredByHeader: false,
  distDir: process.env.E2E_DIST_DIR || ".next", // TEMP e2e
};

export default config;

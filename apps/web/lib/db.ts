import "server-only";
import { createDb, type Db } from "@sa/db";

// Created on first use (not at import) so `next build` needs no secrets.
// Cached on globalThis so Next dev hot reloads don't leak pools.
const g = globalThis as unknown as { __saDb?: ReturnType<typeof createDb> };

function instance() {
  if (!g.__saDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
    g.__saDb = createDb(url, { max: 10 });
  }
  return g.__saDb;
}

export const getDb = (): Db => instance().db;
export const getPool = () => instance().pool;

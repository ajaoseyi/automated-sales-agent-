import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";

/** One visitor id per browser per test link (httpOnly cookie, scoped to this link's path). */
const cookieName = (token: string) => `sa_sbx_${token.slice(0, 12)}`;

export async function visitorId(token: string, create: boolean): Promise<string | null> {
  const jar = await cookies();
  const existing = jar.get(cookieName(token))?.value;
  if (existing && /^v_[A-Za-z0-9_-]{16,40}$/.test(existing)) return existing;
  if (!create) return null;
  const id = `v_${randomBytes(16).toString("base64url")}`;
  jar.set(cookieName(token), id, { httpOnly: true, sameSite: "lax", path: `/chat/${token}`, maxAge: 60 * 60 * 24 * 30, secure: process.env.NODE_ENV === "production" });
  return id;
}

import { sql } from "@sa/db";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/** For the uptime monitor: 200 when the app can reach Postgres. */
export async function GET() {
  try {
    await sql`select 1`.execute(getDb());
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}

"use server";
import { revalidatePath } from "next/cache";
import { newSandboxToken, sql } from "@sa/db";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

/** Create a test-chat link. The raw token is returned once (only its hash is stored). */
export async function createTestLink(businessId: string, label: string): Promise<{ url?: string; error?: string }> {
  try {
    await requireEditor(businessId);
    const t = newSandboxToken();
    await tenant(businessId, (trx) =>
      trx.insertInto("sandbox_links").values({ business_id: businessId, token_hash: t.hash, label: label.trim().slice(0, 60) || "Test link" }).execute(),
    );
    revalidatePath(`/b/${businessId}`);
    return { url: `${(process.env.APP_URL ?? "").replace(/\/$/, "")}/chat/${t.token}` };
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    console.error("[test-links] create failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't create the link." };
  }
}

export async function revokeTestLink(businessId: string, linkId: string): Promise<{ error?: string }> {
  try {
    await requireEditor(businessId);
    await tenant(businessId, (trx) => trx.updateTable("sandbox_links").set({ revoked_at: sql`now()` }).where("id", "=", linkId).where("revoked_at", "is", null).execute());
    revalidatePath(`/b/${businessId}`);
    return {};
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    return { error: "Couldn't turn the link off." };
  }
}

"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createBusiness, sql } from "@sa/db";
import { getDb } from "@/lib/db";
import { requireUser, tenant } from "@/lib/session";
import { siteHref } from "@/lib/website";
import { importFromWebsite, SiteError, type SiteImport } from "@/lib/website-import";

const Input = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().max(80).optional(),
  website: z.string().trim().max(300).optional(),
});

/**
 * "Fill from website" on Create your business: reads the site and returns
 * field values for the browser. Nothing is saved here.
 */
export async function previewNewBusinessSite(raw: string): Promise<{ error?: string; result?: SiteImport }> {
  try {
    await requireUser();
    if (raw.length > 300) return { error: "That address is too long." };
    return { result: await importFromWebsite(raw) };
  } catch (e) {
    if (e instanceof SiteError) return { error: e.message };
    console.error("[dashboard] website import failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't read that website. Please try again." };
  }
}

export async function createBusinessAction(formData: FormData) {
  const user = await requireUser();
  const input = Input.parse({
    name: formData.get("name"),
    category: formData.get("category") || undefined,
    website: formData.get("website") || undefined,
  });
  const id = await createBusiness(getDb(), user.id, input);
  const website = siteHref(input.website);
  if (website) {
    // Kept on the business so Basics shows it; a failure here mustn't lose the new business.
    await tenant(id, (trx) =>
      trx
        .updateTable("businesses")
        .set({ identity: sql`coalesce(identity, '{}'::jsonb) || jsonb_build_object('website', ${website}::text)`, updated_at: sql`now()` })
        .where("id", "=", id)
        .execute(),
    ).catch((e) => console.error("[dashboard] saving website failed:", e instanceof Error ? e.message : e));
  }
  redirect(`/b/${id}/onboarding/basics`);
}

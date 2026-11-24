"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { sql, type Tx } from "@sa/db";
import { blobStore } from "@/lib/files";
import { enqueueExtractDocument, enqueueMergeProfile } from "@/lib/jobs";
import { getProgress, nextStep, type StepKey } from "@/lib/onboarding";
import { parseNairaToKobo } from "@/lib/money";
import { extractWhereWhen, type Extracted } from "@/lib/where-when-ai";
import { cleanWhereWhen } from "@/lib/where-when";
import { importFromWebsite, SiteError, type SiteImport } from "@/lib/website-import";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export interface ActionState {
  error?: string;
}

class UserError extends Error {}

/**
 * Shared shape of every step save: check the role, run the write under RLS in
 * one transaction, then go to the next step. redirect() must stay outside the
 * try/catch because it works by throwing.
 */
async function saveStep(
  businessId: string,
  step: StepKey,
  fn: (trx: Tx) => Promise<void>,
  goTo?: string | (() => string | undefined),
  /** Runs after the transaction commits (e.g. queue a background job). Failures are logged, not shown. */
  after?: () => Promise<unknown>,
): Promise<ActionState> {
  try {
    await requireEditor(businessId);
    await tenant(businessId, fn);
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Some fields aren't valid." };
    console.error(`[onboarding:${step}] save failed:`, e instanceof Error ? e.message : e);
    return { error: "Couldn't save. Please try again." };
  }
  if (after) await after().catch((e) => console.error(`[onboarding:${step}] after-save hook failed:`, e instanceof Error ? e.message : e));
  revalidatePath(`/b/${businessId}`, "layout");
  const target = typeof goTo === "function" ? goTo() : goTo;
  redirect(target ?? `/b/${businessId}/onboarding/${nextStep(step)}`);
}

const text = (max: number, label: string) => z.string().trim().max(max, `${label} is too long (max ${max} characters).`);
const opt = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");

// ---------------------------------------------------------------- 1. basics
const MAX_WHERE_WHEN = 1500;
const WhereWhenText = text(MAX_WHERE_WHEN, "Where and when");
const Basics = z.object({
  name: z.string().trim().min(2, "Business name is required.").max(120),
  category: text(80, "Category"),
  about: text(2000, "About"),
  vision: text(600, "Vision"),
  mission: text(600, "Mission"),
  where_when: WhereWhenText,
  agent_name: text(40, "Agent name"),
  greeting: text(300, "Greeting"),
  instagram: text(60, "Instagram"),
  cac_number: text(40, "CAC number"),
  website: text(300, "Website"),
});

/**
 * "Fill from website" on Basics: reads the site and returns field values for
 * the browser to drop into the form. Nothing is saved until the owner saves.
 */
export async function previewWebsite(businessId: string, raw: string): Promise<{ error?: string; result?: SiteImport }> {
  try {
    await requireEditor(businessId);
    if (raw.length > 300) return { error: "That address is too long." };
    return { result: await importFromWebsite(raw) };
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof SiteError) return { error: e.message };
    console.error("[onboarding:basics] website import failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't read that website. Please try again." };
  }
}

/**
 * "Check" button on the Where and when field: shows what was understood before
 * saving. Editors only, so viewers can't spend the LLM budget.
 */
export async function previewWhereWhen(businessId: string, raw: string): Promise<{ error?: string; result?: Extracted }> {
  try {
    await requireEditor(businessId);
    return { result: await extractWhereWhen(WhereWhenText.parse(raw)) };
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "That text isn't valid." };
    console.error("[onboarding:basics] preview failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't read that. Please try again." };
  }
}

/**
 * The result the owner previewed with "Check", if it was for exactly this text.
 * It's re-validated like AI output; the editor could type any hours anyway.
 */
function checkedResult(raw: string, text: string): Extracted | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { text?: unknown; locations?: unknown; hours?: unknown };
    if (typeof v.text !== "string" || v.text.replace(/\r\n?/g, "\n").trim() !== text) return null;
    return { ...cleanWhereWhen(v), via: "ai" };
  } catch {
    return null;
  }
}

export async function saveBasics(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  // Extract before opening the transaction: an LLM call can take seconds.
  // Browsers submit textarea line breaks as \r\n; the client-side copy has \n.
  const whereWhen = opt(fd.get("where_when")).replace(/\r\n?/g, "\n").trim();
  let extracted: Extracted;
  try {
    await requireEditor(businessId);
    WhereWhenText.parse(whereWhen);
    extracted = checkedResult(opt(fd.get("where_when_checked")), whereWhen) ?? (await extractWhereWhen(whereWhen));
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Where and when isn't valid." };
    console.error("[onboarding:basics] extraction failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't read Where and when. Please try again." };
  }
  if (whereWhen && !extracted.locations.length && !Object.keys(extracted.hours).length) {
    return { error: "We couldn't find a location or opening hours in “Where and when”. Try something like: 12 Allen Avenue, Ikeja. Open Mon–Sat 9am–6pm, closed Sunday." };
  }
  return saveStep(businessId, "basics", async (trx) => {
    const v = Basics.parse({
      name: opt(fd.get("name")),
      category: opt(fd.get("category")),
      about: opt(fd.get("about")),
      vision: opt(fd.get("vision")),
      mission: opt(fd.get("mission")),
      where_when: whereWhen,
      agent_name: opt(fd.get("agent_name")),
      greeting: opt(fd.get("greeting")),
      instagram: opt(fd.get("instagram")),
      cac_number: opt(fd.get("cac_number")),
      website: opt(fd.get("website")),
    });
    const current = await trx.selectFrom("businesses").select("identity").where("id", "=", businessId).executeTakeFirstOrThrow();
    const identity = { ...((current.identity ?? {}) as Record<string, unknown>), agent_name: v.agent_name, greeting: v.greeting, instagram: v.instagram, cac_number: v.cac_number, website: v.website };
    await trx
      .updateTable("businesses")
      .set({
        name: v.name,
        category: v.category || null,
        about: v.about || null,
        vision: v.vision || null,
        mission: v.mission || null,
        where_when: v.where_when || null,
        locations: extracted.locations,
        hours: JSON.stringify(extracted.hours),
        identity: JSON.stringify(identity),
        updated_at: sql`now()`,
      })
      .where("id", "=", businessId)
      .execute();
  });
}

// ---------------------------------------------------------------- 2. products
const ProductRow = z.object({
  id: z.string().uuid().optional().or(z.literal("")),
  name: z.string().trim().max(200),
  variant: z.string().trim().max(200).default(""),
  price: z.string().trim().max(30),
  in_stock: z.boolean(),
  description: z.string().trim().max(2000).default(""),
});
const Rows = <T extends z.ZodType>(row: T, max: number) => z.array(row).max(max, `Up to ${max} rows.`);

function parseRows<T extends z.ZodType>(fd: FormData, schema: T): z.infer<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(opt(fd.get("rows")) || "[]");
  } catch {
    throw new UserError("The table couldn't be read. Reload the page and try again.");
  }
  return schema.parse(raw);
}

export async function saveProducts(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  // New products have no photos yet, and photos can only be attached to saved
  // products. So when this save added any, come back to this step's photos
  // panel instead of moving on; plain edits continue to Delivery as before.
  let added = 0;
  const goTo = () => (added > 0 ? `/b/${businessId}/onboarding/products?photos=${added}` : undefined);
  return saveStep(businessId, "products", async (trx) => {
    added = 0;
    const rows = parseRows(fd, Rows(ProductRow, 1000)).filter((r) => r.name || r.price);
    const clean = rows.map((r, i) => {
      if (!r.name) throw new UserError(`Row ${i + 1}: product name is missing.`);
      const kobo = parseNairaToKobo(r.price);
      if (kobo === null) throw new UserError(`Row ${i + 1} (${r.name}): "${r.price || "empty"}" isn't a valid price.`);
      return { id: r.id || undefined, name: r.name, variant: r.variant || null, price_kobo: kobo, in_stock: r.in_stock, description: r.description || null };
    });
    const existing = new Set((await trx.selectFrom("products").select("id").execute()).map((p) => p.id));
    const keep = new Set(clean.filter((r) => r.id && existing.has(r.id)).map((r) => r.id!));
    const toDelete = [...existing].filter((id) => !keep.has(id));
    // Photos of removed products go with them (rows cascade; blobs deleted below).
    const orphanBlobs = toDelete.length
      ? (await trx.selectFrom("product_images").select("storage_path").where("product_id", "in", toDelete).execute()).map((r) => r.storage_path)
      : [];
    if (toDelete.length) await trx.deleteFrom("products").where("id", "in", toDelete).execute();
    for (const r of clean) {
      const values = { name: r.name, variant: r.variant, price_kobo: r.price_kobo, in_stock: r.in_stock, description: r.description };
      if (r.id && keep.has(r.id)) await trx.updateTable("products").set({ ...values, updated_at: sql`now()` }).where("id", "=", r.id).execute();
      else {
        await trx.insertInto("products").values({ ...values, business_id: businessId }).execute();
        added++;
      }
    }
    await Promise.all(orphanBlobs.map((k) => blobStore().delete(k).catch(() => {})));
  }, goTo);
}

export async function deleteProductImage(businessId: string, imageId: string): Promise<ActionState> {
  try {
    await requireEditor(businessId);
    if (!/^[0-9a-f-]{36}$/i.test(imageId)) return { error: "Unknown photo." };
    const img = await tenant(businessId, (trx) => trx.deleteFrom("product_images").where("id", "=", imageId).returning("storage_path").executeTakeFirst());
    if (!img) return { error: "That photo no longer exists." };
    await blobStore().delete(img.storage_path);
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    console.error("[onboarding:products] photo delete failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't delete the photo." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

// ---------------------------------------------------------------- 3. delivery
const ZoneRow = z.object({ zone: z.string().trim().max(120), fee: z.string().trim().max(30), eta: z.string().trim().max(120).default("") });

export async function saveZones(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  return saveStep(businessId, "delivery", async (trx) => {
    const rows = parseRows(fd, Rows(ZoneRow, 100)).filter((r) => r.zone || r.fee);
    const seen = new Set<string>();
    const clean = rows.map((r, i) => {
      if (!r.zone) throw new UserError(`Row ${i + 1}: area name is missing.`);
      const k = r.zone.toLowerCase();
      if (seen.has(k)) throw new UserError(`"${r.zone}" is listed twice.`);
      seen.add(k);
      const fee = parseNairaToKobo(r.fee);
      if (fee === null) throw new UserError(`Row ${i + 1} (${r.zone}): "${r.fee || "empty"}" isn't a valid fee.`);
      return { business_id: businessId, zone: r.zone, fee_kobo: fee, eta: r.eta || null };
    });
    // Zones aren't referenced by id anywhere, so replace the set.
    await trx.deleteFrom("delivery_zones").execute();
    if (clean.length) await trx.insertInto("delivery_zones").values(clean).execute();
  });
}

// ---------------------------------------------------------------- 4. protocols
/** The business's draft profile version (created on first use). */
async function draftVersion(trx: Tx, businessId: string): Promise<string> {
  const found = await trx.selectFrom("profile_versions").select("id").where("status", "=", "draft").executeTakeFirst();
  if (found) return found.id;
  const { max } = await trx.selectFrom("profile_versions").select((eb) => eb.fn.max("version").as("max")).executeTakeFirstOrThrow();
  const row = await trx
    .insertInto("profile_versions")
    .values({ business_id: businessId, version: Number(max ?? 0) + 1, status: "draft" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function saveProtocols(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  return saveStep(businessId, "protocols", async (trx) => {
    const situations = await trx.selectFrom("situations").select(["key", "situation"]).execute();
    const answers = situations.map((s) => ({ ...s, text: opt(fd.get(`answer_${s.key}`)).trim() }));
    const tooLong = answers.find((a) => a.text.length > 2000);
    if (tooLong) throw new UserError(`"${tooLong.situation}" is too long (max 2000 characters).`);
    const versionId = await draftVersion(trx, businessId);
    for (const a of answers) {
      if (!a.text) {
        await trx.deleteFrom("protocol_cards").where("profile_version_id", "=", versionId).where("source", "=", "form").where("situation_key", "=", a.key).execute();
        continue;
      }
      await trx
        .insertInto("protocol_cards")
        .values({
          business_id: businessId,
          profile_version_id: versionId,
          situation_key: a.key,
          title: a.situation,
          owner_words: a.text,
          // The agent uses the owner's words until the merge job translates them into a rule.
          rule_summary: a.text,
          source: "form",
          source_ref: "onboarding",
          status: "draft",
        })
        .onConflict((oc) =>
          oc.columns(["profile_version_id", "situation_key"]).where("source", "=", "form").doUpdateSet({
            // An unchanged answer keeps its translated rule; a reworded one is used as-is until retranslated.
            rule_summary: sql`case when protocol_cards.owner_words = excluded.owner_words then protocol_cards.rule_summary else excluded.rule_summary end`,
            rule_note: sql`case when protocol_cards.owner_words = excluded.owner_words then protocol_cards.rule_note else null end`,
            owner_words: a.text,
            status: "draft",
            updated_at: sql`now()`,
          }),
        )
        .execute();
    }
  }, undefined, () => enqueueMergeProfile({ businessId }));
}

export async function deleteDocument(businessId: string, documentId: string): Promise<ActionState> {
  try {
    await requireEditor(businessId);
    if (!/^[0-9a-f-]{36}$/i.test(documentId)) return { error: "Unknown document." };
    const doc = await tenant(businessId, (trx) =>
      trx.deleteFrom("documents").where("id", "=", documentId).returning("storage_path").executeTakeFirst(),
    );
    if (!doc) return { error: "That document no longer exists." };
    await blobStore().delete(doc.storage_path);
    // Its rules come out of the draft profile on the next merge.
    await enqueueMergeProfile({ businessId }).catch((e) => console.error("[onboarding:documents] merge enqueue failed:", e.message));
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    console.error("[onboarding:documents] delete failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't delete the document." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

/** Read a document again (after a failure, or once AI reading has been switched on). */
export async function retryDocument(businessId: string, documentId: string): Promise<ActionState> {
  try {
    await requireEditor(businessId);
    if (!/^[0-9a-f-]{36}$/i.test(documentId)) return { error: "Unknown document." };
    const doc = await tenant(businessId, (trx) =>
      trx
        .updateTable("documents")
        .set({ extraction_status: "pending", extraction_error: null })
        .where("id", "=", documentId)
        .where("extraction_status", "in", ["failed", "pending"])
        .returning("id")
        .executeTakeFirst(),
    );
    if (!doc) return { error: "This document is already being read or has been read." };
    await enqueueExtractDocument({ businessId, documentId });
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    console.error("[onboarding:documents] retry failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't retry. Please try again." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

// ------------------------------------------------- rules, FAQs and tone (live on save)
/** Small edits on the Protocols step that save straight away (no redirect). */
async function editProfile(businessId: string, label: string, fn: (trx: Tx, versionId: string) => Promise<void>): Promise<ActionState> {
  try {
    await requireEditor(businessId);
    await tenant(businessId, async (trx) => fn(trx, await draftVersion(trx, businessId)));
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "That isn't valid." };
    console.error(`[onboarding:${label}] failed:`, e instanceof Error ? e.message : e);
    return { error: "Couldn't save. Please try again." };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

/** Stop the agent using a rule read from a document. It stays removed when the document is merged again. */
export async function removeDocumentRule(businessId: string, cardId: string): Promise<ActionState> {
  return editProfile(businessId, "remove-rule", async (trx, versionId) => {
    if (!/^[0-9a-f-]{36}$/i.test(cardId)) throw new UserError("Unknown rule.");
    const res = await trx
      .updateTable("protocol_cards")
      .set({ status: "rejected", updated_at: sql`now()` })
      .where("id", "=", cardId)
      .where("profile_version_id", "=", versionId)
      .where("source", "=", "document")
      .executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw new UserError("That rule has changed. Reload the page.");
  });
}

export async function deleteFaq(businessId: string, index: number): Promise<ActionState> {
  return editProfile(businessId, "faq", async (trx, versionId) => {
    const v = await trx.selectFrom("profile_versions").select("faqs").where("id", "=", versionId).executeTakeFirstOrThrow();
    const faqs = Array.isArray(v.faqs) ? [...v.faqs] : [];
    if (!Number.isInteger(index) || index < 0 || index >= faqs.length) throw new UserError("That FAQ no longer exists.");
    faqs.splice(index, 1);
    await trx.updateTable("profile_versions").set({ faqs: JSON.stringify(faqs) }).where("id", "=", versionId).execute();
  });
}

export async function saveTone(businessId: string, tone: string): Promise<ActionState> {
  return editProfile(businessId, "tone", async (trx, versionId) => {
    const t = z.string().trim().max(600, "Keep it under 600 characters.").parse(tone);
    await trx.updateTable("profile_versions").set({ tone_summary: t || null }).where("id", "=", versionId).execute();
  });
}

// ---------------------------------------------------------------- 5. handoff
const PHONE =/^\+?[0-9][0-9 ()-]{6,18}[0-9]$/;
const Contact = z
  .string()
  .trim()
  .min(1, "Add a phone number or email for handoffs.")
  .max(120)
  .refine((v) => z.string().email().safeParse(v).success || PHONE.test(v), "Enter a valid phone number (e.g. +234 803 000 0000) or email.");

export async function saveHandoff(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  return saveStep(businessId, "handoff", async (trx) => {
    const contact = Contact.parse(opt(fd.get("contact")));
    const rules = await trx.selectFrom("escalation_rules").select(["id", "key"]).where("status", "=", "approved").execute();
    for (const r of rules) {
      await trx.updateTable("escalation_rules").set({ enabled: fd.get(`enabled_${r.key}`) === "on", escalation_contact: contact }).where("id", "=", r.id).execute();
    }
  });
}

// ---------------------------------------------------------------- 6. review
export async function finishOnboarding(businessId: string, _prev: ActionState, _fd: FormData): Promise<ActionState> {
  return saveStep(
    businessId,
    "review",
    async (trx) => {
      const p = await getProgress(trx, businessId);
      if (!p.canFinish) throw new UserError("Finish the required steps first (basics, products, delivery and handoff).");
      await trx.updateTable("businesses").set({ onboarding_completed_at: sql`now()`, updated_at: sql`now()` }).where("id", "=", businessId).execute();
    },
    `/b/${businessId}?onboarded=1`,
  );
}

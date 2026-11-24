"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { channelAccountOwner, sql } from "@sa/db";
import {
  exchangeCode,
  findPhoneNumber,
  isGraphId,
  openAccessToken,
  registerNumber,
  sealAccessToken,
  subscribeApp,
  unsubscribeApp,
  wabaIdsForToken,
  WhatsAppOnboardingError,
} from "@sa/whatsapp";
import { getDb } from "@/lib/db";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";
import { BRAND } from "@/lib/brand";

export interface WhatsAppConnectResult {
  ok?: string;
  error?: string;
}

const MAX_NUMBERS = 5;
const GraphId = z.string().refine(isGraphId, "Invalid id from Meta.");

const Finish = z
  .object({
    code: z.string().min(10, "Meta didn't return a signup code. Try again.").max(2048),
    wabaId: GraphId.nullable(),
    phoneNumberId: GraphId.nullable(),
    mode: z.enum(["coexistence", "api_only"]),
    pin: z.string().regex(/^\d{6}$/, "The PIN must be 6 digits.").nullable(),
  })
  .refine((v) => v.mode !== "api_only" || v.pin, { message: "Set a 6-digit PIN for the number.", path: ["pin"] });

class UserError extends Error {}

function friendly(e: unknown): string {
  if (e instanceof UserError || e instanceof NotAllowedError) return e.message;
  if (e instanceof z.ZodError) return e.issues[0]?.message ?? "Some details aren't valid.";
  if (e instanceof WhatsAppOnboardingError) {
    const why = e.message.slice(0, 200);
    switch (e.step) {
      case "exchange":
        return `Meta didn't accept the signup (${why}). Start again; the code is only valid for a few minutes.`;
      case "lookup":
        return `${why}.`;
      case "subscribe":
        return `Couldn't turn on messages for that account (${why}). Try again in a minute.`;
      case "register":
        return e.message.toLowerCase().includes("pin")
          ? "That number already has a two-step verification PIN. Enter that PIN, or reset it in WhatsApp Manager."
          : `Couldn't register the number for messaging (${why}).`;
      default:
        return why;
    }
  }
  console.error("[whatsapp-connect] failed:", e instanceof Error ? e.message : e);
  return "Couldn't connect the number. Please try again.";
}

/**
 * Last step of Embedded Signup. The browser hands us Meta's one-time code and
 * the ids the business picked; we exchange the code, confirm with Meta that the
 * token really reaches that number, subscribe our app to its webhooks, register
 * it (Cloud-API-only numbers), and store the number with its sealed token.
 */
export async function finishWhatsAppSignup(
  businessId: string,
  input: { code: string; wabaId: string | null; phoneNumberId: string | null; mode: string; pin: string | null },
): Promise<WhatsAppConnectResult> {
  try {
    await requireEditor(businessId);
    const v = Finish.parse(input);

    // Network calls, outside any transaction.
    const token = await exchangeCode(v.code);
    let wabaId = v.wabaId;
    if (!wabaId) {
      // The signup window didn't report the account; ask Meta what the token was granted.
      const ids = await wabaIdsForToken(token);
      if (ids.length !== 1) throw new UserError("Couldn't tell which WhatsApp Business Account you picked. Connect again and choose one account.");
      wabaId = ids[0]!;
    }
    const number = await findPhoneNumber(wabaId, v.phoneNumberId, token);

    const owner = await channelAccountOwner(getDb(), "whatsapp_cloud", number.id);
    if (owner && owner !== businessId) {
      throw new UserError(`${number.displayNumber ?? "This number"} is already connected to another business on ${BRAND}. Contact support to move it.`);
    }
    const existing = await tenant(businessId, async (trx) => {
      const row = await trx.selectFrom("channel_accounts").select("id").where("provider", "=", "whatsapp_cloud").where("external_id", "=", number.id).executeTakeFirst();
      if (!row) {
        const { n } = await trx
          .selectFrom("channel_accounts")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .where("status", "!=", "disconnected")
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_NUMBERS) throw new UserError(`You can connect up to ${MAX_NUMBERS} numbers.`);
      }
      return row;
    });

    await subscribeApp(wabaId, token);
    if (v.mode === "api_only") await registerNumber(number.id, v.pin!, token);

    const id = existing?.id ?? randomUUID();
    const sealed = sealAccessToken(businessId, id, token);
    const values = {
      waba_id: wabaId,
      display_number: number.displayNumber,
      verified_name: number.verifiedName,
      mode: v.mode,
      status: "active" as const,
      access_token_encrypted: sealed,
      connected_via: "embedded_signup" as const,
      last_error: null,
    };
    await tenant(businessId, (trx) =>
      trx
        .insertInto("channel_accounts")
        .values({ id, business_id: businessId, provider: "whatsapp_cloud", external_id: number.id, ...values })
        .onConflict((oc) => oc.columns(["provider", "external_id"]).doUpdateSet({ ...values, updated_at: sql`now()` }))
        .execute(),
    );
    revalidatePath(`/b/${businessId}/connections`);
    revalidatePath(`/b/${businessId}`);
    return { ok: `${number.displayNumber ?? "Your number"} is connected. Send it a message from another phone to try it.` };
  } catch (e) {
    return { error: friendly(e) };
  }
}

const Id = z.string().uuid();

/** Pause or resume a connected number. Paused: incoming messages are ignored and nothing is sent. */
export async function setChannelActive(businessId: string, channelId: string, active: boolean): Promise<void> {
  await requireEditor(businessId);
  Id.parse(channelId);
  await tenant(businessId, (trx) =>
    trx
      .updateTable("channel_accounts")
      .set({ status: active ? "active" : "disabled", updated_at: sql`now()` })
      .where("id", "=", channelId)
      .where("status", "!=", "disconnected")
      .execute(),
  );
  revalidatePath(`/b/${businessId}/connections`);
}

/**
 * Disconnect a number: stop our app receiving its webhooks and delete its
 * token. The row (and the chat history linked to it) stays; connecting the
 * same number again brings it back.
 */
export async function disconnectChannel(businessId: string, channelId: string): Promise<void> {
  await requireEditor(businessId);
  Id.parse(channelId);
  const row = await tenant(businessId, async (trx) => {
    const r = await trx.selectFrom("channel_accounts").select(["id", "waba_id", "access_token_encrypted"]).where("id", "=", channelId).executeTakeFirst();
    if (!r) return null;
    // Unsubscribing is per WABA: keep it if another of this business's numbers there stays connected.
    const shared = r.waba_id
      ? await trx
          .selectFrom("channel_accounts")
          .select("id")
          .where("waba_id", "=", r.waba_id)
          .where("id", "!=", r.id)
          .where("status", "!=", "disconnected")
          .executeTakeFirst()
      : undefined;
    return { ...r, shared: !!shared };
  });
  if (!row) return;

  let lastError: string | null = null;
  const token = openAccessToken(businessId, row.id, row.access_token_encrypted);
  if (token && row.waba_id && !row.shared) {
    try {
      await unsubscribeApp(row.waba_id, token);
    } catch (e) {
      // Still disconnect here: the webhook ignores numbers that aren't active.
      lastError = `Unsubscribe failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`;
    }
  }
  await tenant(businessId, (trx) =>
    trx
      .updateTable("channel_accounts")
      .set({ status: "disconnected", access_token_encrypted: null, last_error: lastError, updated_at: sql`now()` })
      .where("id", "=", channelId)
      .execute(),
  );
  revalidatePath(`/b/${businessId}/connections`);
}

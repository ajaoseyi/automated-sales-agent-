import { open, parseMasterKey, seal } from "@sa/storage";

/**
 * Self-serve number onboarding (Meta Embedded Signup) and per-number tokens.
 *
 * Flow (see docs/playbooks/whatsapp-onboarding.md):
 *   1. The browser runs Embedded Signup and gets a short-lived `code` plus the
 *      chosen WABA id and phone number id.
 *   2. exchangeCode()      code -> business token (server side, uses the app secret)
 *   3. findPhoneNumber()   proves the token really reaches that WABA and number
 *   4. subscribeApp()      our app receives that WABA's webhooks
 *   5. registerNumber()    Cloud-API-only numbers; never for coexistence
 *
 * Env: WHATSAPP_APP_ID, WHATSAPP_APP_SECRET, WHATSAPP_GRAPH_VERSION.
 */

const DEFAULT_GRAPH_VERSION = "v23.0";
const graphBase = () => `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION || DEFAULT_GRAPH_VERSION}`;

export class WhatsAppOnboardingError extends Error {
  constructor(
    message: string,
    readonly step: "exchange" | "lookup" | "subscribe" | "register" | "unsubscribe",
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Meta ids are numeric strings. Anything else never reaches a URL. */
export const isGraphId = (v: unknown): v is string => typeof v === "string" && /^\d{5,25}$/.test(v);

async function graph(
  step: WhatsAppOnboardingError["step"],
  method: "GET" | "POST" | "DELETE",
  path: string,
  token: string | null,
  body?: Record<string, unknown>,
): Promise<Record<string, any>> {
  const res = await fetch(`${graphBase()}/${path}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) throw new WhatsAppOnboardingError(json.error?.message ?? `Meta returned ${res.status}`, step, json.error?.code);
  return json;
}

/** Exchange the Embedded Signup code for a business integration token. */
export async function exchangeCode(code: string): Promise<string> {
  const appId = process.env.WHATSAPP_APP_ID;
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!appId || !secret) throw new WhatsAppOnboardingError("WHATSAPP_APP_ID and WHATSAPP_APP_SECRET must be set", "exchange");
  if (!code || code.length > 2048) throw new WhatsAppOnboardingError("Missing signup code", "exchange");
  const q = new URLSearchParams({ client_id: appId, client_secret: secret, code });
  const json = await graph("exchange", "GET", `oauth/access_token?${q}`, null);
  if (typeof json.access_token !== "string") throw new WhatsAppOnboardingError("Meta returned no access token", "exchange");
  return json.access_token;
}

/**
 * WABA ids a business token was granted (from debug_token's granular scopes).
 * Fallback for when the signup window didn't report which account was picked.
 */
export async function wabaIdsForToken(token: string): Promise<string[]> {
  const appId = process.env.WHATSAPP_APP_ID;
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!appId || !secret) throw new WhatsAppOnboardingError("WHATSAPP_APP_ID and WHATSAPP_APP_SECRET must be set", "lookup");
  const q = new URLSearchParams({ input_token: token, access_token: `${appId}|${secret}` });
  const json = await graph("lookup", "GET", `debug_token?${q}`, null);
  const scopes = (json.data?.granular_scopes ?? []) as { scope?: string; target_ids?: string[] }[];
  const ids = scopes.filter((s) => s.scope === "whatsapp_business_management").flatMap((s) => s.target_ids ?? []);
  return [...new Set(ids.filter(isGraphId))];
}

export interface WabaPhoneNumber {
  id: string;
  displayNumber: string | null;
  verifiedName: string | null;
}

/** Numbers in a WABA the token can read. Fails if the token can't reach the WABA. */
export async function listPhoneNumbers(wabaId: string, token: string): Promise<WabaPhoneNumber[]> {
  if (!isGraphId(wabaId)) throw new WhatsAppOnboardingError("Invalid WhatsApp Business Account id", "lookup");
  const json = await graph("lookup", "GET", `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`, token);
  return ((json.data ?? []) as Record<string, any>[])
    .filter((p) => isGraphId(p.id))
    .map((p) => ({ id: p.id, displayNumber: p.display_phone_number ?? null, verifiedName: p.verified_name ?? null }));
}

/**
 * The number the business picked, checked against what the token can see.
 * The ids come from the browser, so they are only trusted once Meta confirms
 * the number is in that WABA. Without a phone number id (some signup events
 * omit it), the WABA's only number is used.
 */
export async function findPhoneNumber(wabaId: string, phoneNumberId: string | null, token: string): Promise<WabaPhoneNumber> {
  const numbers = await listPhoneNumbers(wabaId, token);
  if (phoneNumberId) {
    const n = numbers.find((p) => p.id === phoneNumberId);
    if (!n) throw new WhatsAppOnboardingError("That number isn't in the WhatsApp Business Account you connected", "lookup");
    return n;
  }
  if (numbers.length === 1) return numbers[0]!;
  throw new WhatsAppOnboardingError(
    numbers.length ? "That account has several numbers; connect again and pick one" : "That account has no phone number yet",
    "lookup",
  );
}

/** Subscribe our app to the WABA's webhooks (messages, echoes...). Safe to repeat. */
export async function subscribeApp(wabaId: string, token: string): Promise<void> {
  if (!isGraphId(wabaId)) throw new WhatsAppOnboardingError("Invalid WhatsApp Business Account id", "subscribe");
  await graph("subscribe", "POST", `${wabaId}/subscribed_apps`, token);
}

export async function unsubscribeApp(wabaId: string, token: string): Promise<void> {
  if (!isGraphId(wabaId)) throw new WhatsAppOnboardingError("Invalid WhatsApp Business Account id", "unsubscribe");
  await graph("unsubscribe", "DELETE", `${wabaId}/subscribed_apps`, token);
}

/**
 * Register a number for Cloud API sending, setting its two-step verification
 * PIN (or matching the one it already has). Cloud-API-only numbers only: a
 * coexistence number stays registered to the WhatsApp Business app.
 */
export async function registerNumber(phoneNumberId: string, pin: string, token: string): Promise<void> {
  if (!isGraphId(phoneNumberId)) throw new WhatsAppOnboardingError("Invalid phone number id", "register");
  if (!/^\d{6}$/.test(pin)) throw new WhatsAppOnboardingError("The PIN must be 6 digits", "register");
  await graph("register", "POST", `${phoneNumberId}/register`, token, { messaging_product: "whatsapp", pin });
}

// ---------------------------------------------------------------- tokens at rest
const tokenAad = (businessId: string, channelAccountId: string) => `wa-token:${businessId}:${channelAccountId}`;

/** Seal a business token for channel_accounts.access_token_encrypted (STORAGE_MASTER_KEY). */
export function sealAccessToken(businessId: string, channelAccountId: string, token: string): Buffer {
  return seal(parseMasterKey(process.env.STORAGE_MASTER_KEY), Buffer.from(token, "utf8"), tokenAad(businessId, channelAccountId));
}

/** The number's own token, or undefined (hand-linked number: use WHATSAPP_ACCESS_TOKEN). */
export function openAccessToken(businessId: string, channelAccountId: string, sealed: Buffer | null): string | undefined {
  if (!sealed) return undefined;
  return open(parseMasterKey(process.env.STORAGE_MASTER_KEY), sealed, tokenAad(businessId, channelAccountId)).toString("utf8");
}

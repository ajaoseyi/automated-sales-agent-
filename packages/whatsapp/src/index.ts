import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * WhatsApp Cloud API (Meta) helpers: webhook signature check, webhook payload
 * parsing, and sending text messages. No database access here.
 *
 * Env:
 *   WHATSAPP_APP_SECRET     Meta app secret; signs every webhook POST.
 *   WHATSAPP_VERIFY_TOKEN   Any string you choose; Meta echoes it when you register the webhook.
 *   WHATSAPP_ACCESS_TOKEN   Token used to send (temporary or system-user token).
 *   WHATSAPP_GRAPH_VERSION  Graph API version, e.g. v23.0.
 */

export * from "./onboarding";

const DEFAULT_GRAPH_VERSION = "v23.0";

/** Check Meta's X-Hub-Signature-256 header ("sha256=<hex>") against the raw body. */
export function verifySignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface ParsedInbound {
  /** Business number the message was sent to. */
  phoneNumberId: string;
  /** Customer's WhatsApp id (their number in international format, no +). */
  from: string;
  customerName: string | null;
  /** Provider message id (wamid...), for de-duplication. */
  messageId: string;
  type: string;
  /** Text content; for non-text messages a short placeholder like "[image]". */
  text: string;
  /** Media id for image/audio/video/document/sticker messages. */
  mediaId: string | null;
  timestamp: Date;
}

/* Minimal shape of the webhook body; everything is optional because Meta sends many event kinds. */
interface WebhookBody {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: Record<string, any>[];
      };
    }[];
  }[];
}

const MEDIA_TYPES = ["image", "audio", "video", "document", "sticker"];

/** Pull customer messages out of a webhook body (delivery ticks: parseStatuses). */
export function parseWebhook(body: unknown): ParsedInbound[] {
  const b = body as WebhookBody;
  if (b?.object !== "whatsapp_business_account") return [];
  const out: ParsedInbound[] = [];
  for (const entry of b.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const v = change.value;
      const phoneNumberId = v?.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      for (const m of v?.messages ?? []) {
        if (typeof m.from !== "string" || typeof m.id !== "string") continue;
        const contact = v?.contacts?.find((c) => c.wa_id === m.from) ?? v?.contacts?.[0];
        const type = String(m.type ?? "unknown");
        out.push({
          phoneNumberId,
          from: m.from,
          customerName: contact?.profile?.name ?? null,
          messageId: m.id,
          type,
          text: messageText(m, type),
          mediaId: MEDIA_TYPES.includes(type) ? (m[type]?.id ?? null) : null,
          timestamp: new Date(Number(m.timestamp ?? 0) * 1000 || Date.now()),
        });
      }
    }
  }
  return out;
}

export interface ParsedEcho {
  /** Business number the teammate sent from. */
  phoneNumberId: string;
  /** Customer's WhatsApp id (international number, no +). */
  to: string;
  messageId: string;
  type: string;
  text: string;
  timestamp: Date;
}

/**
 * Messages a teammate sent from the WhatsApp Business app on the same number
 * (coexistence, webhook field "smb_message_echoes"). Edits and deletions are
 * ignored; echoes without a phone-number recipient (username-only) are skipped.
 */
export function parseEchoes(body: unknown): ParsedEcho[] {
  const b = body as WebhookBody & { entry?: { changes?: { value?: { message_echoes?: Record<string, any>[] } }[] }[] };
  if (b?.object !== "whatsapp_business_account") return [];
  const out: ParsedEcho[] = [];
  for (const entry of b.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "smb_message_echoes") continue;
      const v = change.value as { metadata?: { phone_number_id?: string }; message_echoes?: Record<string, any>[] } | undefined;
      const phoneNumberId = v?.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      for (const m of v?.message_echoes ?? []) {
        const type = String(m.type ?? "unknown");
        if (typeof m.to !== "string" || typeof m.id !== "string" || type === "revoke" || type === "edit") continue;
        out.push({ phoneNumberId, to: m.to, messageId: m.id, type, text: messageText(m, type), timestamp: new Date(Number(m.timestamp ?? 0) * 1000 || Date.now()) });
      }
    }
  }
  return out;
}

export interface ParsedStatus {
  phoneNumberId: string;
  /** Our outbound message's id (wamid...). */
  messageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  /** For failures: Meta's reason, translated where we know the code. */
  error: string | null;
}

/** Meta error codes a teammate is likely to hit, in plain words. */
const SEND_ERRORS: Record<number, string> = {
  131047: "More than 24 hours since the customer's last message; WhatsApp only allows a template now",
  131026: "The customer's WhatsApp can't receive this message (old app, or not on WhatsApp)",
  131049: "WhatsApp held it back to protect the customer from too many business messages",
  131050: "The customer has stopped marketing messages from this business",
  131051: "WhatsApp doesn't support this message type",
  131053: "The photo or file couldn't be sent",
  130472: "The customer's number is part of a WhatsApp experiment and can't be messaged now",
  131030: "This number isn't on the test number's allowed list",
  131056: "Too many messages to this customer in a short time; wait a little",
};

/** Plain-words explanation of a Meta send error. */
export function explainSendError(code: number | undefined, fallback: string): string {
  return (code !== undefined && SEND_ERRORS[code]) || fallback;
}

/** Delivery ticks for messages we sent (webhook "statuses"). */
export function parseStatuses(body: unknown): ParsedStatus[] {
  const b = body as WebhookBody & { entry?: { changes?: { value?: { statuses?: Record<string, any>[] } }[] }[] };
  if (b?.object !== "whatsapp_business_account") return [];
  const out: ParsedStatus[] = [];
  for (const entry of b.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const v = change.value as { metadata?: { phone_number_id?: string }; statuses?: Record<string, any>[] } | undefined;
      const phoneNumberId = v?.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      for (const s of v?.statuses ?? []) {
        if (typeof s.id !== "string" || !["sent", "delivered", "read", "failed"].includes(s.status)) continue;
        const err = Array.isArray(s.errors) ? s.errors[0] : undefined;
        out.push({
          phoneNumberId,
          messageId: s.id,
          status: s.status,
          error: s.status === "failed" ? explainSendError(typeof err?.code === "number" ? err.code : undefined, String(err?.error_data?.details ?? err?.title ?? err?.message ?? "Not delivered")) : null,
        });
      }
    }
  }
  return out;
}

function messageText(m: Record<string, any>, type: string): string {
  switch (type) {
    case "text":
      return String(m.text?.body ?? "");
    case "button":
      return String(m.button?.text ?? "");
    case "interactive":
      return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[interactive]");
    case "location":
      return `[location ${m.location?.latitude},${m.location?.longitude}${m.location?.name ? ` ${m.location.name}` : ""}]`;
    default: {
      const caption = m[type]?.caption;
      return caption ? `[${type}] ${caption}` : `[${type}]`;
    }
  }
}

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | undefined,
  ) {
    super(message);
  }
  /** Errors that won't succeed on retry (bad recipient, outside 24h window, auth). */
  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 429;
  }
}

interface SendOpts {
  phoneNumberId: string;
  accessToken?: string;
  graphVersion?: string;
  timeoutMs?: number;
}

async function graphPost(opts: SendOpts, path: "messages" | "media", body: string | FormData, what: string): Promise<Record<string, any>> {
  const token = opts.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  if (!token) throw new Error("WHATSAPP_ACCESS_TOKEN is not set");
  const version = opts.graphVersion || process.env.WHATSAPP_GRAPH_VERSION || DEFAULT_GRAPH_VERSION;
  const res = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(opts.phoneNumberId)}/${path}`, {
    method: "POST",
    headers: { ...(typeof body === "string" ? { "content-type": "application/json" } : {}), authorization: `Bearer ${token}` },
    body,
    signal: AbortSignal.timeout(opts.timeoutMs ?? (path === "media" ? 60_000 : 15_000)),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    throw new WhatsAppSendError(`WhatsApp ${what} failed (${res.status}): ${json.error?.message ?? "unknown error"}`, res.status, json.error?.code);
  }
  return json;
}

async function sendMessage(opts: SendOpts & { to: string }, message: Record<string, unknown>): Promise<string> {
  const json = await graphPost(opts, "messages", JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: opts.to, ...message }), "send");
  const id = json.messages?.[0]?.id;
  if (!id) throw new WhatsAppSendError("WhatsApp send returned no message id", 200, undefined);
  return id as string;
}

/** Send a text message. Returns the provider message id (wamid...). */
export function sendText(opts: SendOpts & { to: string; body: string }): Promise<string> {
  // WhatsApp caps text bodies at 4096 characters.
  return sendMessage(opts, { type: "text", text: { body: opts.body.slice(0, 4096), preview_url: false } });
}

/** WhatsApp image messages take JPEG or PNG up to 5 MB. */
export const WHATSAPP_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const WHATSAPP_IMAGE_TYPES = ["image/jpeg", "image/png"] as const;

/** Upload a file to WhatsApp's media store. Returns the media id (valid for 30 days). */
export async function uploadMedia(opts: SendOpts & { bytes: Buffer; mimeType: string; filename?: string }): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", opts.mimeType);
  form.append("file", new Blob([new Uint8Array(opts.bytes)], { type: opts.mimeType }), opts.filename ?? "photo");
  const json = await graphPost(opts, "media", form, "media upload");
  if (typeof json.id !== "string") throw new WhatsAppSendError("WhatsApp media upload returned no id", 200, undefined);
  return json.id;
}

/**
 * Send an image, either one uploaded with uploadMedia (mediaId) or a public
 * https URL that Meta fetches itself (link). Returns the message id.
 */
export function sendImage(opts: SendOpts & { to: string; mediaId?: string; link?: string; caption?: string }): Promise<string> {
  if (!opts.mediaId === !opts.link) throw new Error("sendImage needs exactly one of mediaId or link");
  const caption = opts.caption?.trim().slice(0, 1024);
  return sendMessage(opts, { type: "image", image: { ...(opts.mediaId ? { id: opts.mediaId } : { link: opts.link }), ...(caption ? { caption } : {}) } });
}

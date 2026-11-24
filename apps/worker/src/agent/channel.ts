import type { Tx } from "@sa/db";
import { openAccessToken, sendImage, sendText, WhatsAppSendError } from "@sa/whatsapp";
import { loadStoredPhotos, mediaIdFor } from "./media";
import type { PhotoRef } from "./photos";

/**
 * Where a reply goes. The agent is channel-agnostic: it produces text (and
 * maybe photos); the adapter delivers them and returns provider message ids.
 *  - whatsapp: Meta Cloud API
 *  - sandbox:  the owner's test chat (/chat/<token>); delivery = the stored
 *              message itself, which the page polls for
 */
export interface SentPhoto {
  caption: string;
  mediaRef: string;
  channelMessageId: string | null;
}

export type SendResult = { ok: true; id: string | null } | { ok: false; permanent: true; reason: string };

export interface ChannelAdapter {
  channel: "whatsapp" | "sandbox";
  /** Whether this channel can deliver product photos. */
  photos: boolean;
  sendText(text: string): Promise<SendResult>;
  sendPhotos(images: PhotoRef[]): Promise<SentPhoto[]>;
}

type TxRunner = <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>;

export function sandboxAdapter(): ChannelAdapter {
  return { channel: "sandbox", photos: false, sendText: async () => ({ ok: true, id: null }), sendPhotos: async () => [] };
}

/**
 * The token to send from a number with: its own (connected from the dashboard
 * through Embedded Signup) or undefined, meaning WHATSAPP_ACCESS_TOKEN (a number
 * linked by hand with db:link-whatsapp).
 */
export async function whatsappTokenFor(trx: Tx, businessId: string, phoneNumberId: string): Promise<string | undefined> {
  const row = await trx
    .selectFrom("channel_accounts")
    .select(["id", "access_token_encrypted"])
    .where("provider", "=", "whatsapp_cloud")
    .where("external_id", "=", phoneNumberId)
    .where("business_id", "=", businessId)
    .executeTakeFirst();
  return row ? openAccessToken(businessId, row.id, row.access_token_encrypted) : undefined;
}

export function whatsappAdapter(tx: TxRunner, businessId: string, phoneNumberId: string, to: string, accessToken?: string): ChannelAdapter {
  return {
    channel: "whatsapp",
    photos: true,
    async sendText(body) {
      try {
        return { ok: true, id: await sendText({ phoneNumberId, accessToken, to, body }) };
      } catch (e) {
        // e.g. 131030 recipient not in the test number's allowed list, or 131047 outside the 24h window.
        if (e instanceof WhatsAppSendError && e.permanent) return { ok: false, permanent: true, reason: `${e.message} (code ${e.code ?? "?"})` };
        throw e; // network / 5xx / 429: let pg-boss retry
      }
    },
    // Photos go after the text. The text is already out, so a failed photo is
    // logged and skipped rather than retrying the whole turn (which would resend it).
    async sendPhotos(images) {
      if (!images.length) return [];
      const stored = await tx((trx) => loadStoredPhotos(trx, images.flatMap((i) => (i.kind === "stored" ? [i.imageId] : [])), phoneNumberId));
      const sent: SentPhoto[] = [];
      for (const img of images) {
        try {
          if (img.kind === "stored") {
            const photo = stored.get(img.imageId);
            if (!photo) continue; // deleted since the turn started
            const mediaId = await mediaIdFor(tx, businessId, phoneNumberId, photo, accessToken);
            const id = await sendImage({ phoneNumberId, accessToken, to, mediaId, caption: img.caption });
            sent.push({ caption: img.caption, mediaRef: `product_image:${photo.id}`, channelMessageId: id });
          } else {
            const id = await sendImage({ phoneNumberId, accessToken, to, link: img.url, caption: img.caption });
            sent.push({ caption: img.caption, mediaRef: img.url.slice(0, 2000), channelMessageId: id });
          }
        } catch (e) {
          console.error(`[agent-turn] photo not sent (${img.kind === "stored" ? img.imageId : img.url}):`, e instanceof Error ? e.message : e);
          if (e instanceof WhatsAppSendError && e.permanent && e.code === 131047) break; // outside the 24h window: nothing else will go
        }
      }
      return sent;
    },
  };
}

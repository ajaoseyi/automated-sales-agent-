import { sql, type BusinessJob, type Db, type Tx } from "@sa/db";
import { chat, chatWithTools, llmAvailable, traced, withTraceAttributes, type ChatMessage, type TraceHandle } from "@sa/llm";
import { openSession, openToken } from "@sa/mcp";
import { sendImage, sendText, WhatsAppSendError } from "@sa/whatsapp";
import { businessHandler } from "../handler";
import { buildSystemPrompt, parseAgentReply, type AgentContext } from "../agent/prompt";
import { loadAgentTools, runToolLoop, toolsPromptSection, type AgentTools, type ToolCallLog } from "../agent/tools";
import { bookingConfig, bookingLinkTool, bookingPromptSection } from "../agent/booking";
import { loadStoredPhotos, mediaIdFor } from "../agent/media";
import { photosPromptSection, photosTool, type PhotoRef, type ProductPhotos } from "../agent/photos";

export interface AgentTurnJob extends BusinessJob {
  conversationId: string;
  /** The inbound message that triggered this turn. */
  messageId: string;
}

const HISTORY_LIMIT = 20;

/**
 * One customer turn: load the business facts and recent chat, ask the model,
 * send the reply on the customer's channel, store it.
 *
 * Only the newest inbound message gets an answer, so a burst of three customer
 * messages produces one reply. The LLM call and the send happen outside any
 * transaction so no DB connection is held while waiting on the network.
 */
export function agentTurnHandler(db: Db) {
  return businessHandler<AgentTurnJob>(db, ({ job, tx }) => {
    const { businessId, conversationId, messageId } = job.data;
    // One Langfuse trace per turn; all turns of a conversation share a session.
    return withTraceAttributes(
      { traceName: "agent-turn", sessionId: conversationId, tags: ["whatsapp"], metadata: { businessId, messageId, jobId: job.id } },
      () => traced("agent-turn", { type: "agent" }, (obs) => runTurn(job.data, tx, obs)),
    );
  });
}

async function runTurn(
  { businessId, conversationId, messageId }: AgentTurnJob,
  tx: <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>,
  obs: TraceHandle,
): Promise<void> {
  const turn = await tx((trx) => loadTurn(trx, businessId, conversationId, messageId));
  if (!turn) {
    obs.update({ output: { skipped: "superseded, paused, already answered, or not a channel we send on" } });
    return;
  }
  obs.update({ input: turn.history.at(-1)?.content, metadata: { historyLength: turn.history.length } });

  if (!llmAvailable("CHAT")) {
    console.warn("[agent-turn] no LLM available (set a provider key and ALLOW_REAL_DATA_ON_FREE_TIER=true); not replying");
    obs.update({ level: "WARNING", output: { skipped: "no LLM available" } });
    return;
  }

  let system = buildSystemPrompt(turn.context);
  turn.tools.builtins = [];
  // Built-in booking link, when the business has set up its booking page.
  const booking = bookingConfig(turn.context.business.identity);
  if (booking) {
    turn.tools.builtins.push(bookingLinkTool(booking));
    system += bookingPromptSection();
  }
  if (turn.tools.tools.length) system += toolsPromptSection(turn.context.business.name, [...turn.tools.connections.values()]);
  // Photos: the owner's uploads, plus image URLs from the business's own lookup tools.
  const allowUrls = turn.tools.tools.length > 0;
  if (turn.photos.length || allowUrls) {
    turn.tools.builtins.push(photosTool(turn.photos, { allowUrls }));
    system += photosPromptSection(turn.photos, allowUrls);
  }

  let raw: string;
  let toolCalls: ToolCallLog[] = [];
  let links: string[] = [];
  let images: PhotoRef[] = [];
  if (turn.tools.tools.length || turn.tools.builtins?.length) {
    // Live lookups through the business's own MCP servers (read-only), plus built-in tools.
    const out = await runToolLoop(
      {
        chat: (messages, tools) => chatWithTools(messages, tools, { temperature: 0.3, maxTokens: 2000 }),
        openSession,
        token: (c) => openToken(businessId, c.id, c.sealedToken),
      },
      [{ role: "system", content: system }, ...turn.history],
      turn.tools,
    );
    raw = out.text;
    toolCalls = out.calls;
    links = out.links;
    images = out.images;
  } else {
    raw = await chat([{ role: "system", content: system }, ...turn.history], { temperature: 0.3, maxTokens: 2000 });
  }
  const reply = parseAgentReply(raw);
  // The customer must get the link the tool built, character for character,
  // even if the model paraphrased or dropped it.
  const link = links.at(-1);
  if (link && !reply.text.includes(link)) reply.text = `${reply.text.replace(/https?:\/\/\S+/g, "").trim()}\n\n${link}`.trim();
  obs.update({
    output: reply.text,
    metadata: { handoffReason: reply.handoffReason ?? null, toolCalls: toolCalls.length, photosQueued: images.length },
  });

  let channelMessageId: string;
  try {
    channelMessageId = await sendText({ phoneNumberId: turn.phoneNumberId, to: turn.to, body: reply.text });
  } catch (e) {
    if (e instanceof WhatsAppSendError && e.permanent) {
      // e.g. 131030 recipient not in the test number's allowed list, or 131047 outside the 24h window.
      console.error(`[agent-turn] ${e.message} (code ${e.code ?? "?"}); not retrying`);
      obs.update({ level: "ERROR", statusMessage: `WhatsApp send failed: ${e.message} (code ${e.code ?? "?"})` });
      return;
    }
    throw e; // network / 5xx / 429: let pg-boss retry
  }

  // Photos go after the text. The text is already out, so a failed photo is
  // logged and skipped rather than retrying the whole turn (which would resend it).
  const sentPhotos = await sendPhotos(tx, businessId, turn, images);

  await tx(async (trx) => {
    if (toolCalls.length) {
      await trx
        .insertInto("tool_calls")
        .values(
          toolCalls.map((c) => ({
            business_id: businessId,
            conversation_id: conversationId,
            connection_id: c.connectionId,
            tool_name: c.toolName,
            arguments: JSON.stringify(c.arguments),
            ok: c.ok,
            result_preview: c.resultPreview,
            duration_ms: c.durationMs,
          })),
        )
        .execute();
    }
    await trx
      .insertInto("messages")
      .values({
        business_id: businessId,
        conversation_id: conversationId,
        direction: "outbound",
        sender: "agent",
        text: reply.text,
        channel_message_id: channelMessageId,
      })
      .execute();
    if (sentPhotos.length) {
      await trx
        .insertInto("messages")
        .values(
          sentPhotos.map((p) => ({
            business_id: businessId,
            conversation_id: conversationId,
            direction: "outbound" as const,
            sender: "agent" as const,
            // What the model sees in later turns' history.
            text: `[photo${p.caption ? `: ${p.caption}` : ""}]`,
            media_ref: p.mediaRef,
            channel_message_id: p.channelMessageId,
          })),
        )
        .execute();
    }
    await trx
      .updateTable("conversations")
      .set({
        last_message_at: sql`now()`,
        ...(reply.handoffReason ? { status: "paused_for_human" as const, escalation_reason: reply.handoffReason } : {}),
      })
      .where("id", "=", conversationId)
      .execute();
    await trx
      .insertInto("usage_events")
      .values(
        Array.from({ length: 1 + sentPhotos.length }, () => ({
          business_id: businessId,
          kind: "message",
          channel: "whatsapp",
          direction: "outbound" as const,
          sender: "agent" as const,
          conversation_id: conversationId,
        })),
      )
      .execute();
  });
  if (reply.handoffReason) console.log(`[agent-turn] conversation ${conversationId} handed to a human: ${reply.handoffReason}`);
}

interface SentPhoto {
  caption: string;
  mediaRef: string;
  channelMessageId: string;
}

async function sendPhotos(
  tx: <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>,
  businessId: string,
  turn: Turn,
  images: PhotoRef[],
): Promise<SentPhoto[]> {
  if (!images.length) return [];
  const stored = await tx((trx) =>
    loadStoredPhotos(
      trx,
      images.flatMap((i) => (i.kind === "stored" ? [i.imageId] : [])),
      turn.phoneNumberId,
    ),
  );
  const sent: SentPhoto[] = [];
  for (const img of images) {
    try {
      if (img.kind === "stored") {
        const photo = stored.get(img.imageId);
        if (!photo) continue; // deleted since the turn started
        const mediaId = await mediaIdFor(tx, businessId, turn.phoneNumberId, photo);
        const id = await sendImage({ phoneNumberId: turn.phoneNumberId, to: turn.to, mediaId, caption: img.caption });
        sent.push({ caption: img.caption, mediaRef: `product_image:${photo.id}`, channelMessageId: id });
      } else {
        const id = await sendImage({ phoneNumberId: turn.phoneNumberId, to: turn.to, link: img.url, caption: img.caption });
        sent.push({ caption: img.caption, mediaRef: img.url.slice(0, 2000), channelMessageId: id });
      }
    } catch (e) {
      console.error(`[agent-turn] photo not sent (${img.kind === "stored" ? img.imageId : img.url}):`, e instanceof Error ? e.message : e);
      if (e instanceof WhatsAppSendError && e.permanent && e.code === 131047) break; // outside the 24h window: nothing else will go
    }
  }
  return sent;
}

interface Turn {
  context: AgentContext;
  history: ChatMessage[];
  tools: AgentTools;
  photos: ProductPhotos[];
  phoneNumberId: string;
  to: string;
}

export async function loadTurn(trx: Tx, businessId: string, conversationId: string, messageId: string): Promise<Turn | null> {
  const convo = await trx
    .selectFrom("conversations")
    .innerJoin("customers", "customers.id", "conversations.customer_id")
    .leftJoin("channel_accounts", "channel_accounts.id", "conversations.channel_account_id")
    .select([
      "conversations.status",
      "conversations.channel",
      "customers.channel_user_id",
      "customers.name as customer_name",
      "channel_accounts.provider",
      "channel_accounts.external_id",
    ])
    .where("conversations.id", "=", conversationId)
    .executeTakeFirst();
  if (!convo || convo.status !== "agent") return null;
  if (convo.provider !== "whatsapp_cloud" || !convo.external_id) return null;

  // Reply only to the newest message, and only if nothing was sent after it.
  const latest = await trx
    .selectFrom("messages")
    .select(["id", "direction"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  if (!latest || latest.id !== messageId) return null;

  const rows = await trx
    .selectFrom("messages")
    .select(["direction", "text"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .limit(HISTORY_LIMIT)
    .execute();
  const history: ChatMessage[] = rows
    .reverse()
    .filter((r) => r.text)
    .map((r) => ({ role: r.direction === "inbound" ? "user" : "assistant", content: r.text! }));

  const business = await trx
    .selectFrom("businesses")
    .select(["name", "category", "about", "where_when", "locations", "hours", "identity"])
    .where("id", "=", businessId)
    .executeTakeFirstOrThrow();

  const products = await trx
    .selectFrom("products")
    .select(["name", "variant", "price_kobo", "in_stock", "description"])
    .where("business_id", "=", businessId)
    .orderBy("in_stock", "desc")
    .orderBy("name")
    .execute();

  const zones = await trx
    .selectFrom("delivery_zones")
    .select(["zone", "fee_kobo", "eta"])
    .where("business_id", "=", businessId)
    .orderBy("zone")
    .execute();

  // The live (approved) profile. Until a business approves one, the demo falls
  // back to its draft so a freshly onboarded business can be tried on WhatsApp.
  const profile =
    (await trx.selectFrom("profile_versions").select(["id", "tone_summary", "faqs"]).where("business_id", "=", businessId).where("status", "=", "approved").executeTakeFirst()) ??
    (await trx.selectFrom("profile_versions").select(["id", "tone_summary", "faqs"]).where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst());

  const cards = profile
    ? await trx
        .selectFrom("protocol_cards")
        .select(["title", "rule_summary"])
        .where("profile_version_id", "=", profile.id)
        .where("visibility", "=", "public")
        .where("status", "!=", "rejected")
        .execute()
    : [];

  const escalations = await trx
    .selectFrom("escalation_rules")
    .select(["description"])
    .where("business_id", "=", businessId)
    .where("enabled", "=", true)
    .where("status", "=", "approved")
    .execute();

  return {
    context: {
      business: { ...business, hours: business.hours ?? {}, identity: business.identity ?? {} },
      products,
      zones,
      tone: profile?.tone_summary ?? null,
      faqs: Array.isArray(profile?.faqs) ? (profile!.faqs as AgentContext["faqs"]) : [],
      cards,
      escalations,
      customerName: convo.customer_name,
    },
    history,
    tools: await loadAgentTools(trx),
    photos: await loadProductPhotos(trx),
    phoneNumberId: convo.external_id,
    to: convo.channel_user_id,
  };
}

/** Products that have photos, labelled the way the model refers to them. */
export async function loadProductPhotos(trx: Tx): Promise<ProductPhotos[]> {
  const rows = await trx
    .selectFrom("product_images")
    .innerJoin("products", "products.id", "product_images.product_id")
    .select(["product_images.id", "products.id as product_id", "products.name", "products.variant"])
    .orderBy("products.name")
    .orderBy("product_images.position")
    .orderBy("product_images.created_at")
    .execute();
  const byProduct = new Map<string, ProductPhotos>();
  for (const r of rows) {
    let p = byProduct.get(r.product_id);
    if (!p) {
      p = { label: r.variant ? `${r.name} (${r.variant})` : r.name, imageIds: [] };
      byProduct.set(r.product_id, p);
    }
    if (p.imageIds.length < 4) p.imageIds.push(r.id);
  }
  // Two products with the same label would be ambiguous to the model; keep the first.
  const seen = new Set<string>();
  return [...byProduct.values()].filter((p) => !seen.has(p.label.toLowerCase()) && !!seen.add(p.label.toLowerCase()));
}

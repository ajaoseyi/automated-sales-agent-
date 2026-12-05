import type { PgBoss } from "pg-boss";
import { pauseFields, QUEUES, SANDBOX_CHANNEL, sql, type BusinessJob, type Db, type Tx } from "@sa/db";
import { chatWithTools, llmAvailable, traced, withTraceAttributes, type ChatMessage, type ToolChatMessage, type ToolSpec, type TraceHandle } from "@sa/llm";
import { openSession, openToken } from "@sa/mcp";
import { businessHandler } from "../handler";
import { parseAgentReply, type AgentContext, type ParsedReply } from "../agent/prompt";
import { loadAgentTools, runToolLoop, toolsPromptSection, type AgentTools, type ToolCallLog } from "../agent/tools";
import { bookingConfig, bookingLinkTool, bookingPromptSection } from "../agent/booking";
import { photosPromptSection, photosTool, type PhotoRef, type ProductPhotos } from "../agent/photos";
import { newSalesState, salesTools, type CatalogProduct, type Limits, type Quote, type Zone } from "../agent/sales";
import { amountsIn, customerAmounts, guardReply, urlsIn, type GuardContext } from "../agent/guard";
import { sandboxAdapter, whatsappAdapter, whatsappTokenFor, type ChannelAdapter, type SentPhoto } from "../agent/channel";
import { redactText } from "../extract/redact";
import { HISTORY_LIMIT } from "../agent/summary";
import { assembleContext } from "../agent/context";
import { maybeQueueSummary, messagesAfterCursor } from "./summarize-conversation";
import { factAmounts, mergeFacts, parseFacts, type CaseFacts, type OrderFact } from "../agent/facts";

export interface AgentTurnJob extends BusinessJob {
  conversationId: string;
  /** The inbound message that triggered this turn. */
  messageId: string;
  /** The AI is taking the chat back from a teammate (hand-back or "AI replies" ticked). */
  handback?: boolean;
}

/** Added to the system prompt when the AI picks a chat back up from a teammate. */
export const HANDBACK_NOTE =
  "A teammate from the business was handling this chat and has now passed it back to you. Their messages appear as yours in the history. Carry on from where they left off: don't greet the customer again, don't repeat questions they already answered, and keep any promise the teammate made unless it breaks a rule above (if so, hand the chat over).";

/** Logged only: a blocked reply leads to a silent handoff, so this is never sent. */
const FALLBACK_HANDOFF = "(blocked by the guard; handed to a teammate)";

/**
 * One customer turn: load the business facts and recent chat, ask the model
 * (with sales tools that do all the money maths), check the reply with the
 * guard, deliver it on the customer's channel, store it.
 *
 * Only the newest inbound message gets an answer, so a burst of three customer
 * messages produces one reply. The LLM calls and the send happen outside any
 * transaction so no DB connection is held while waiting on the network.
 */
export function agentTurnHandler(db: Db, boss: PgBoss) {
  return businessHandler<AgentTurnJob>(db, ({ job, tx }) => {
    const { businessId, conversationId, messageId } = job.data;
    // One Langfuse trace per turn; all turns of a conversation share a session.
    return withTraceAttributes(
      { traceName: "agent-turn", sessionId: conversationId, tags: ["agent"], metadata: { businessId, messageId, jobId: job.id } },
      () => traced("agent-turn", { type: "agent" }, (obs) => runTurn(job.data, tx, obs, boss)),
    );
  });
}

type TxRunner = <R>(fn: (trx: Tx) => Promise<R>) => Promise<R>;

async function runTurn({ businessId, conversationId, messageId, handback }: AgentTurnJob, tx: TxRunner, obs: TraceHandle, boss: PgBoss): Promise<void> {
  const turn = await tx((trx) => loadTurn(trx, businessId, conversationId, messageId));
  if (!turn) {
    obs.update({ output: { skipped: "superseded, paused, already answered, or not a channel we send on" } });
    return;
  }
  obs.update({ input: turn.history.at(-1)?.content, metadata: { historyLength: turn.history.length, channel: turn.channel.kind } });

  if (!llmAvailable("CHAT")) {
    console.warn("[agent-turn] no LLM available (set a provider key and ALLOW_REAL_DATA_ON_FREE_TIER=true); not replying");
    obs.update({ level: "WARNING", output: { skipped: "no LLM available" } });
    return;
  }

  const channel: ChannelAdapter =
    turn.channel.kind === "whatsapp" ? whatsappAdapter(tx, businessId, turn.channel.phoneNumberId, turn.channel.to, turn.channel.accessToken) : sandboxAdapter();

  // Business facts + case facts/orders + rolling summary, and the history window (variant C).
  const ctx = assembleContext({ agent: turn.context, facts: turn.facts, orders: turn.orders, summary: turn.summary, history: turn.history }, "C");
  let system = handback ? `${ctx.system}

${HANDBACK_NOTE}` : ctx.system;
  turn.tools.builtins = [];
  // Sales tools (always): catalog search, exact quotes, discount check, ready_to_pay, handoff.
  // The app never takes money: ready_to_pay either unlocks the business's own
  // checkout-link tool or hands the chat to a teammate for payment.
  const sales = newSalesState();
  const checkoutTools = turn.tools.tools.filter((t) => t.purpose === "checkout");
  turn.tools.builtins.push(
    ...salesTools({
      products: turn.catalog.products,
      zones: turn.catalog.zones,
      limits: turn.catalog.limits,
      discountHandoff: turn.catalog.discountHandoff,
      state: sales,
      recordOrder: (q, customer) => tx((trx) => insertOrder(trx, businessId, conversationId, q, customer)),
      checkoutTools: checkoutTools.map((t) => t.exposed),
    }),
  );
  turn.tools.gate = (t) =>
    t.purpose === "checkout" && !sales.checkout
      ? "call ready_to_pay first with the agreed items and delivery area. It prices the order and checks whether the owner must approve it."
      : null;
  // Built-in booking link, when the business has set up its booking page.
  const booking = bookingConfig(turn.context.business.identity);
  if (booking) {
    turn.tools.builtins.push(bookingLinkTool(booking));
    system += bookingPromptSection();
  }
  if (turn.tools.tools.length) system += toolsPromptSection(turn.context.business.name, [...turn.tools.connections.values()], turn.tools.tools);
  // Photos: the owner's uploads, plus image URLs from the business's own lookup tools (channels that can show them).
  const allowUrls = turn.tools.tools.length > 0;
  if (channel.photos && (turn.photos.length || allowUrls)) {
    turn.tools.builtins.push(photosTool(turn.photos, { allowUrls }));
    system += photosPromptSection(turn.photos, allowUrls);
  }

  // Every model call is a usage event (latency, errors) for the budget view.
  const callModel = async (messages: ToolChatMessage[], tools: ToolSpec[]) => {
    const t0 = Date.now();
    let error: string | null = null;
    try {
      return await chatWithTools(messages, tools, { temperature: 0.3, maxTokens: 2000 });
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      throw e;
    } finally {
      await tx((trx) => trx.insertInto("usage_events").values({ business_id: businessId, kind: "model_call", profile: "chat", latency_ms: Date.now() - t0, error, conversation_id: conversationId }).execute()).catch(() => {});
    }
  };

  const base: ToolChatMessage[] = [{ role: "system", content: system }, ...ctx.history];
  const out = await runToolLoop(
    { chat: callModel, openSession, token: (c) => openToken(businessId, c.id, c.sealedToken) },
    base,
    turn.tools,
  );
  const toolCalls: ToolCallLog[] = out.calls;
  const links: string[] = out.links;
  const images: PhotoRef[] = out.images;

  // ---- guard: amounts must be real, links must come from the business, nothing internal may leak. One rewrite, then hand over.
  const guardCtx: GuardContext = {
    ...turn.guard,
    allowedKobo: new Set([...turn.guard.allowedKobo, ...sales.amounts]),
    allowedUrls: new Set([...(turn.guard.allowedUrls ?? []), ...out.seenUrls, ...links]),
  };
  let reply: ParsedReply = parseAgentReply(out.text);
  let check = guardReply(reply.text, guardCtx);
  let guardNote: string | null = null;
  if (!check.ok) {
    const fix = await callModel(
      [
        ...base,
        { role: "assistant", content: reply.text },
        { role: "user", content: `[Internal check — not from the customer] Your last message can't be sent: ${check.problems.join(" ")} Rewrite the whole message for the customer. If you can't give a correct amount, call no tools and reply with only: HANDOFF: cannot confirm amount` },
      ],
      [],
    ).catch(() => null);
    const second = fix ? parseAgentReply(fix.content) : null;
    const recheck = second ? guardReply(second.text, guardCtx) : null;
    if (second && recheck?.ok) {
      reply = { text: second.text, handoffReason: second.handoffReason ?? reply.handoffReason };
      guardNote = `rewritten: ${check.problems.join(" | ")}`;
    } else {
      guardNote = `blocked: ${(recheck ?? check).problems.join(" | ")}`;
      reply = { text: FALLBACK_HANDOFF, handoffReason: `guard: ${(recheck ?? check).problems[0]!.slice(0, 120)}` };
    }
    check = guardReply(reply.text, guardCtx);
  }
  if (sales.handoff && !reply.handoffReason) reply.handoffReason = sales.handoff;
  // The customer must get the link a tool built, character for character,
  // even if the model paraphrased or dropped it.
  const link = links.at(-1);
  if (link && !reply.text.includes(link) && !reply.handoffReason?.startsWith("guard:")) reply.text = `${reply.text.replace(/https?:\/\/\S+/g, "").trim()}\n\n${link}`.trim();
  obs.update({
    output: reply.text,
    metadata: { handoffReason: reply.handoffReason ?? null, toolCalls: toolCalls.length, photosQueued: images.length, guard: guardNote, order: sales.checkout?.orderId ?? null },
    ...(guardNote ? { level: "WARNING" as const, statusMessage: `guard ${guardNote.slice(0, 200)}` } : {}),
  });

  // Silent handoff: nothing goes to the customer. The agent goes quiet in this chat
  // and the sales person is alerted to carry on from the same number.
  const silent = !!reply.handoffReason;
  let sentId: string | null = null;
  let sentPhotos: SentPhoto[] = [];
  if (!silent) {
    const sent = await channel.sendText(reply.text);
    if (!sent.ok) {
      console.error(`[agent-turn] ${sent.reason}; not retrying`);
      obs.update({ level: "ERROR", statusMessage: `send failed: ${sent.reason}` });
      return;
    }
    sentId = sent.id;
    sentPhotos = await channel.sendPhotos(images);
  } else {
    obs.update({ output: `(silent handoff — not sent) ${reply.text}` });
  }

  await tx(async (trx) => {
    // Merge this turn's facts with the stored ones (re-read here so a teammate's
    // or another turn's write since loadTurn isn't lost).
    const stored = await trx.selectFrom("conversations").select("facts").where("id", "=", conversationId).executeTakeFirst();
    const merged = mergeFacts(parseFacts(stored?.facts), sales.facts);
    if (merged.changed) {
      await trx.updateTable("conversations").set({ facts: JSON.stringify(merged.facts) }).where("id", "=", conversationId).execute();
    }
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
    if (!silent) {
      await trx
        .insertInto("messages")
        .values({ business_id: businessId, conversation_id: conversationId, direction: "outbound", sender: "agent", text: reply.text, channel_message_id: sentId, status: sentId ? "sent" : null })
        .execute();
      // Keep the business's checkout link that went out with the agreed order.
      if (sales.checkout && link) {
        await trx.updateTable("orders").set({ payment_link: link, updated_at: sql`now()` }).where("id", "=", sales.checkout.orderId).execute();
      }
    }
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
            status: p.channelMessageId ? ("sent" as const) : null,
          })),
        )
        .execute();
    }
    await trx
      .updateTable("conversations")
      .set({
        last_message_at: sql`now()`,
        ...(silent ? { ...pauseFields("escalation", reply.handoffReason ?? "handed to a teammate"), handoff_notified_at: null } : {}),
      })
      .where("id", "=", conversationId)
      .execute();
    if (!silent) {
      await trx
        .insertInto("usage_events")
        .values(
          Array.from({ length: 1 + sentPhotos.length }, () => ({
            business_id: businessId,
            kind: "message",
            channel: channel.channel,
            direction: "outbound" as const,
            sender: "agent" as const,
            conversation_id: conversationId,
          })),
        )
        .execute();
    }
  });
  // The agent's reply (and photos) count too, so +1.
  await maybeQueueSummary(boss, businessId, conversationId, turn.unsummarised + 1 + sentPhotos.length);
  if (silent) {
    console.log(`[agent-turn] conversation ${conversationId} handed to a human (silently): ${reply.handoffReason}`);
    await boss.send(QUEUES.notifyHandoff.name, { businessId, conversationId, reason: reply.handoffReason! }, { singletonKey: conversationId });
  }
}

/**
 * What was agreed in chat, from a tool-computed quote (prices re-derived from the
 * catalog, never from the model). A record only: no money moves through the app;
 * the customer pays on the business's own checkout or to a teammate.
 */
async function insertOrder(trx: Tx, businessId: string, conversationId: string, q: Quote, customer: { name?: string; address?: string }): Promise<string> {
  const row = await trx
    .insertInto("orders")
    .values({
      business_id: businessId,
      conversation_id: conversationId,
      items: JSON.stringify(q.lines.map((l) => ({ product_id: l.productId, name: l.name, variant: l.variant, option: l.option, qty: l.qty, unit_price_kobo: l.unit_kobo }))),
      delivery_zone: q.zone?.zone ?? null,
      delivery_fee_kobo: q.delivery_kobo,
      total_kobo: q.total_kobo,
      customer_details: JSON.stringify({ ...customer, discount_pct: q.discount_pct || undefined }),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

type TurnChannel = { kind: "whatsapp"; phoneNumberId: string; to: string; accessToken?: string } | { kind: "sandbox" };

interface Turn {
  context: AgentContext;
  history: ChatMessage[];
  tools: AgentTools;
  photos: ProductPhotos[];
  channel: TurnChannel;
  /** discountHandoff: the owner's "discount above the limit" handover rule is on. */
  catalog: { products: CatalogProduct[]; zones: Zone[]; limits: Limits; discountHandoff: boolean };
  guard: GuardContext;
  summary: string | null;
  /** Messages newer than the summary (this turn's inbound included). */
  unsummarised: number;
  facts: CaseFacts;
  orders: OrderFact[];
}

export async function loadTurn(trx: Tx, businessId: string, conversationId: string, messageId: string): Promise<Turn | null> {
  const convo = await trx
    .selectFrom("conversations")
    .innerJoin("customers", "customers.id", "conversations.customer_id")
    .leftJoin("channel_accounts", "channel_accounts.id", "conversations.channel_account_id")
    .select(["conversations.status", "conversations.channel", "conversations.facts", "conversations.summary", "conversations.summary_through_message_id", "customers.channel_user_id", "channel_accounts.provider", "channel_accounts.external_id"])
    .where("conversations.id", "=", conversationId)
    .executeTakeFirst();
  if (!convo || convo.status !== "agent") return null;
  const channel: TurnChannel | null =
    convo.channel === SANDBOX_CHANNEL
      ? { kind: "sandbox" }
      : convo.provider === "whatsapp_cloud" && convo.external_id
        ? { kind: "whatsapp", phoneNumberId: convo.external_id, to: convo.channel_user_id, accessToken: await whatsappTokenFor(trx, businessId, convo.external_id) }
        : null;
  if (!channel) return null;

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
    .orderBy("id", "desc")
    .limit(HISTORY_LIMIT)
    .execute();
  const inbound = rows.filter((r) => r.direction === "inbound").map((r) => r.text);
  // Privacy (brief): customer phone numbers / emails / account numbers never go to the model.
  const history: ChatMessage[] = rows
    .reverse()
    .filter((r) => r.text)
    .map((r) => ({ role: r.direction === "inbound" ? "user" : "assistant", content: r.direction === "inbound" ? redactText(r.text!).text : r.text! }));

  const business = await trx
    .selectFrom("businesses")
    .select(["name", "category", "about", "where_when", "locations", "hours", "identity"])
    .where("id", "=", businessId)
    .executeTakeFirstOrThrow();

  const productRows = await trx
    .selectFrom("products")
    .select(["id", "name", "variant", "price_kobo", "in_stock", "description"])
    .where("business_id", "=", businessId)
    .orderBy("in_stock", "desc")
    .orderBy("name")
    .execute();
  const products: CatalogProduct[] = productRows.map((p) => ({ ...p, price_kobo: Number(p.price_kobo) }));

  const zoneRows = await trx.selectFrom("delivery_zones").select(["zone", "fee_kobo", "eta"]).where("business_id", "=", businessId).orderBy("zone").execute();
  const zones: Zone[] = zoneRows.map((z) => ({ ...z, fee_kobo: Number(z.fee_kobo) }));
  const lim = await trx.selectFrom("business_limits").select(["max_discount_pct", "approval_threshold_kobo"]).where("business_id", "=", businessId).executeTakeFirst();
  const limits: Limits = { max_discount_pct: Number(lim?.max_discount_pct ?? 0), approval_threshold_kobo: Number(lim?.approval_threshold_kobo ?? 0) };

  // The working profile: rules go live as soon as they're saved, so this is the
  // (single) draft version. A version published under the old approval flow is
  // only a fallback for a business that somehow has no draft.
  const profile =
    (await trx.selectFrom("profile_versions").select(["id", "tone_summary", "faqs"]).where("business_id", "=", businessId).where("status", "=", "draft").executeTakeFirst()) ??
    (await trx.selectFrom("profile_versions").select(["id", "tone_summary", "faqs"]).where("business_id", "=", businessId).where("status", "=", "approved").executeTakeFirst());

  const allCards = profile
    ? await trx.selectFrom("protocol_cards").select(["title", "rule_summary", "visibility"]).where("profile_version_id", "=", profile.id).where("status", "!=", "rejected").execute()
    : [];
  const cards = allCards.filter((c) => c.visibility === "public");
  const internal = allCards.filter((c) => c.visibility === "internal").map((c) => c.rule_summary);

  const escalations = await trx
    .selectFrom("escalation_rules")
    .select(["key", "description", "escalation_contact"])
    .where("business_id", "=", businessId)
    .where("enabled", "=", true)
    .where("status", "=", "approved")
    .execute();

  const facts = parseFacts(convo.facts);
  const pending = await messagesAfterCursor(trx, conversationId, convo.summary_through_message_id)
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .executeTakeFirstOrThrow();
  const orderRows = await trx
    .selectFrom("orders")
    .select(["id", "items", "delivery_zone", "total_kobo", "status", "created_at"])
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "desc")
    .limit(3)
    .execute();
  const orders: OrderFact[] = orderRows.reverse().map((o) => ({
    id: o.id,
    items: Array.isArray(o.items) ? o.items : [],
    delivery_zone: o.delivery_zone,
    total_kobo: Number(o.total_kobo),
    status: o.status,
    created_at: new Date(o.created_at as unknown as string),
  }));

  const faqs = Array.isArray(profile?.faqs) ? (profile!.faqs as AgentContext["faqs"]) : [];
  const allowedKobo = new Set<number>([
    ...products.map((p) => p.price_kobo),
    ...zones.map((z) => z.fee_kobo),
    ...amountsIn(cards.map((c) => c.rule_summary)),
    // Rules can be the owner's own words ("delivery na 2k"), so read them as loosely as customer text.
    ...customerAmounts(cards.map((c) => c.rule_summary)),
    ...amountsIn(faqs.flatMap((f) => [f.a ?? f.answer, f.q ?? f.question])),
    ...amountsIn(products.map((p) => p.description)),
    ...customerAmounts(inbound),
    ...factAmounts(facts, orders),
  ]);
  // Links the agent may send besides this turn's tool links: the business's own
  // facts and links already sent in this chat. Never a link a customer pasted.
  const allowedUrls = new Set(
    urlsIn([
      business.about,
      business.where_when,
      ...Object.values(business.identity ?? {}).filter((v): v is string => typeof v === "string"),
      ...cards.map((c) => c.rule_summary),
      ...faqs.flatMap((f) => [f.a ?? f.answer, f.q ?? f.question]),
      ...products.map((p) => p.description),
      ...rows.filter((r) => r.direction === "outbound").map((r) => r.text),
    ]),
  );

  return {
    context: {
      business: { ...business, hours: business.hours ?? {}, identity: business.identity ?? {} },
      products: productRows,
      zones: zoneRows,
      tone: profile?.tone_summary ?? null,
      faqs,
      cards,
      escalations: escalations.map((e) => ({ description: e.description })),
      // Privacy (brief): no customer names in model calls.
      customerName: null,
    },
    history,
    tools: await loadAgentTools(trx),
    photos: channel.kind === "whatsapp" ? await loadProductPhotos(trx) : [],
    channel,
    catalog: { products, zones, limits, discountHandoff: escalations.some((e) => e.key === "discount_above_limit") },
    summary: convo.summary,
    unsummarised: Number(pending.n),
    facts,
    orders,
    guard: { allowedKobo, allowedUrls, secrets: [...new Set(escalations.map((e) => e.escalation_contact).filter((c): c is string => !!c))], internalTexts: internal },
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

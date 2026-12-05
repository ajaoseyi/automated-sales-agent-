"use server";
import { revalidatePath } from "next/cache";
import { recordSandboxMessage, resetSandboxConversation, resolveSandboxToken, withSystem } from "@sa/db";
import { getDb } from "@/lib/db";
import { enqueueAgentTurn, enqueueNotifyPush } from "@/lib/jobs";
import { visitorId } from "@/lib/sandbox";

export interface SandboxState {
  error?: string;
}

/** A message from the test chat: store it as the system actor of the link's business, then queue the agent. */
export async function sendSandboxMessage(token: string, text: string): Promise<SandboxState> {
  const msg = String(text ?? "").trim();
  if (!msg) return { error: "Type a message first." };
  if (msg.length > 1000) return { error: "Please keep messages under 1000 characters." };
  const businessId = await resolveSandboxToken(getDb(), token);
  if (!businessId) return { error: "This test link is no longer valid." };
  const visitor = (await visitorId(token, true))!;
  const res = await withSystem(getDb(), { businessId }, (trx) => recordSandboxMessage(trx, businessId, { visitorId: visitor, text: msg }));
  if (res === "busy") return { error: "Hang on — still replying to your last message." };
  if (res === "limited") return { error: "That's the limit for this hour. Try again later." };
  if (res.status === "agent") {
    try {
      await enqueueAgentTurn({ businessId, conversationId: res.conversationId, messageId: res.messageId });
    } catch (e) {
      console.error("[sandbox] enqueue failed:", e instanceof Error ? e.message : e);
      return { error: "The assistant couldn't be reached. Try again in a moment." };
    }
  } else {
    // A teammate is handling the test chat: alert their devices, as for a real customer.
    await enqueueNotifyPush({ businessId, conversationId: res.conversationId }).catch(() => {});
  }
  revalidatePath(`/chat/${token}`);
  return {};
}

/** Start over with an empty chat. */
export async function resetSandbox(token: string): Promise<SandboxState> {
  const businessId = await resolveSandboxToken(getDb(), token);
  if (!businessId) return { error: "This test link is no longer valid." };
  const visitor = await visitorId(token, false);
  if (visitor) await withSystem(getDb(), { businessId }, (trx) => resetSandboxConversation(trx, visitor));
  revalidatePath(`/chat/${token}`);
  return {};
}

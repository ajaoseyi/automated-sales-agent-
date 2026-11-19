import type { Metadata } from "next";
import { resolveSandboxToken, SANDBOX_CHANNEL, withSystem } from "@sa/db";
import { getDb } from "@/lib/db";
import { visitorId } from "@/lib/sandbox";
import { SandboxChat } from "./SandboxChat";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Test chat", robots: { index: false, follow: false } };

/**
 * Public test chat for a business's agent (link from the dashboard). Anyone with
 * the link can chat, so it never shows anything but this visitor's own chat.
 */
export default async function SandboxPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const businessId = await resolveSandboxToken(getDb(), token);
  if (!businessId) {
    return (
      <main className="container narrow">
        <div className="card">
          <h1>Link not available</h1>
          <p className="muted">This test link is invalid or has been turned off. Ask the business for a new one.</p>
        </div>
      </main>
    );
  }
  const visitor = await visitorId(token, false);
  const data = await withSystem(getDb(), { businessId }, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "identity"]).where("id", "=", businessId).executeTakeFirstOrThrow();
    const convo = visitor
      ? await trx
          .selectFrom("conversations")
          .innerJoin("customers", "customers.id", "conversations.customer_id")
          .select(["conversations.id", "conversations.status", "conversations.escalation_reason"])
          .where("customers.channel", "=", SANDBOX_CHANNEL)
          .where("customers.channel_user_id", "=", visitor)
          .where("conversations.status", "!=", "closed")
          .orderBy("conversations.last_message_at", "desc")
          .executeTakeFirst()
      : undefined;
    const messages = convo
      ? await trx.selectFrom("messages").select(["id", "direction", "sender", "text"]).where("conversation_id", "=", convo.id).orderBy("created_at").limit(200).execute()
      : [];
    return { business, convo, messages };
  });
  const identity = (data.business.identity ?? {}) as Record<string, unknown>;
  const agentName = typeof identity.agent_name === "string" && identity.agent_name ? identity.agent_name : `${data.business.name} assistant`;

  return (
    <main className="container narrow sandbox">
      <div className="card chat-card">
        <header className="chat-head">
          <div className="avatar" aria-hidden>{agentName.slice(0, 1).toUpperCase()}</div>
          <div>
            <strong>{agentName}</strong>
            <div className="muted small">{data.business.name} · test chat</div>
          </div>
        </header>
        <p className="test-banner small">This is a test of the sales assistant. Orders and payments here are demo only.</p>
        <SandboxChat
          token={token}
          messages={data.messages.filter((m) => m.text).map((m) => ({ id: m.id, mine: m.direction === "inbound", human: m.sender === "human", text: m.text! }))}
          status={data.convo?.status ?? "agent"}
          greeting={typeof identity.greeting === "string" ? identity.greeting : null}
        />
      </div>
    </main>
  );
}

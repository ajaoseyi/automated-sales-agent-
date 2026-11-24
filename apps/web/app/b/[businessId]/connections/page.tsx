import { canEdit, requireMember, tenant } from "@/lib/session";
import { connectServer, deleteConnection, refreshServer, setConnectionActive, setToolEnabled, setToolPurpose } from "./actions";
import { ConnectForm } from "./ConnectForm";
import { WhatsAppConnect } from "./WhatsAppConnect";
import { disconnectChannel, finishWhatsAppSignup, setChannelActive } from "./whatsapp-actions";
import { Chat, LinkIcon } from "@/components/icons";
import { BRAND } from "@/lib/brand";

export const dynamic = "force-dynamic";

const when = (d: unknown) =>
  d ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(new Date(d as string | Date)) : "never";

export default async function ConnectionsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { role } = await requireMember(businessId);
  const editor = canEdit(role);

  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select(["name", "identity"]).where("id", "=", businessId).executeTakeFirstOrThrow();
    const connections = await trx
      .selectFrom("mcp_connections")
      .select(["id", "name", "url", "status", "server_name", "last_checked_at", "last_error"])
      .orderBy("created_at")
      .execute();
    const tools = await trx
      .selectFrom("mcp_tools")
      .select(["id", "connection_id", "name", "title", "description", "read_only", "enabled", "definition_hash", "approved_hash", "purpose"])
      .orderBy("name")
      .execute();
    // Only calls to the business's own systems; the agent's built-in sales tools aren't lookups.
    const calls = await trx
      .selectFrom("tool_calls")
      .where("connection_id", "is not", null)
      .select(["id", "tool_name", "ok", "duration_ms", "created_at", "result_preview"])
      .orderBy("created_at", "desc")
      .limit(15)
      .execute();
    const channels = await trx
      .selectFrom("channel_accounts")
      .select(["id", "display_number", "verified_name", "label", "mode", "status", "connected_via", "last_error", "updated_at"])
      .where("business_id", "=", businessId)
      .orderBy("created_at")
      .execute();
    return { business, connections, tools, calls, channels };
  });

  const identity = (data.business.identity ?? {}) as Record<string, unknown>;
  const agent = typeof identity.agent_name === "string" && identity.agent_name.trim() ? identity.agent_name.trim() : "your agent";
  const Agent = agent === "your agent" ? "Your agent" : agent;
  // Self-serve signup needs the Meta app id and an Embedded Signup configuration (see docs/playbooks/whatsapp-onboarding.md).
  const signup =
    process.env.WHATSAPP_APP_ID && process.env.WHATSAPP_ES_CONFIG_ID
      ? { appId: process.env.WHATSAPP_APP_ID, configId: process.env.WHATSAPP_ES_CONFIG_ID, graphVersion: process.env.WHATSAPP_GRAPH_VERSION || "v23.0" }
      : null;
  const connected = data.channels.filter((c) => c.status !== "disconnected");

  return (
    <main className="shell">
      <div className="page-head">
        <h1>Connections</h1>
        <p>Where {agent} talks to customers, and the systems it can check.</p>
      </div>

      <section className="stack" aria-labelledby="ch-h">
        <p className="eyebrow" id="ch-h">Channels</p>
        {connected.length === 0 && (
          <div className="card inline">
            <span className="icon-tile lg ok" aria-hidden><Chat /></span>
            <div className="stack-sm" style={{ flex: "1 1 300px", gap: 4 }}>
              <h2>WhatsApp</h2>
              <span className="small muted">No WhatsApp number connected yet. Until then, try {agent} with a test chat link from the overview.</span>
            </div>
          </div>
        )}
        {data.channels.map((c) => {
          const live = c.status === "active";
          const gone = c.status === "disconnected";
          return (
            <div className="card conn" key={c.id}>
              <div className="conn-top">
                <span className="icon-tile lg ok" aria-hidden><Chat /></span>
                <div style={{ flex: "1 1 220px" }}>
                  <div className="row" style={{ gap: 8 }}>
                    <h2>WhatsApp</h2>
                    <span className={`chip ${gone || !live ? "" : c.mode === "test" ? "chip-warn" : "chip-ok"}`}>
                      {gone ? "Disconnected" : !live ? "Paused" : c.mode === "test" ? "Test mode" : "Live"}
                    </span>
                  </div>
                  <span style={{ fontSize: 15 }}>
                    {c.display_number ? <span className="mono">{c.display_number}</span> : "Number pending"}
                    {c.verified_name ? ` · ${c.verified_name}` : ""}
                    {c.label ? ` · ${c.label}` : ""}
                  </span>
                </div>
                {editor && !gone && (
                  <div className="row" style={{ gap: 8 }}>
                    <form action={setChannelActive.bind(null, businessId, c.id, !live)}>
                      <button type="submit" className="secondary small-button">{live ? "Pause" : "Resume"}</button>
                    </form>
                    <form action={disconnectChannel.bind(null, businessId, c.id)}>
                      <button type="submit" className="danger-text small-button">Disconnect</button>
                    </form>
                  </div>
                )}
              </div>
              <dl className="conn-facts">
                <div><dt>How it works</dt><dd>{MODE_LABEL[c.mode] ?? c.mode}</dd></div>
                <div><dt>Connected</dt><dd>{c.connected_via === "embedded_signup" ? "From this dashboard" : "By the support team"}</dd></div>
                <div><dt>Last changed</dt><dd>{when(c.updated_at)}</dd></div>
              </dl>
              {(c.last_error || !live) && (
                <div className="conn-body">
                  {!live && !gone && <p className="small muted">Paused: {agent} ignores new messages on this number until you resume it.</p>}
                  {gone && <p className="small muted">{agent} no longer receives this number&apos;s messages. Connect it again below to bring it back.</p>}
                  {c.last_error && <p className="notice danger" role="alert">{c.last_error}</p>}
                </div>
              )}
            </div>
          );
        })}

        {editor ? (
          signup ? (
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>{connected.length ? "Connect another number" : "Connect your WhatsApp number"}</h2>
                  <p>
                    Sign in with the Facebook account that manages your business, pick or create your WhatsApp Business Account, and choose the number.
                    {` ${Agent}`} starts answering as soon as it&apos;s connected.
                  </p>
                </div>
              </div>
              <WhatsAppConnect {...signup} action={finishWhatsAppSignup.bind(null, businessId)} />
            </div>
          ) : (
            <p className="small muted">Connecting a number from here isn&apos;t switched on yet. Contact support to link your WhatsApp number.</p>
          )
        ) : (
          <p className="small muted">Only the owner or an admin can connect a WhatsApp number.</p>
        )}
      </section>

      <section className="stack" aria-labelledby="sys-h">
        <p className="eyebrow" id="sys-h">Your systems</p>
        <div className="card inline">
          <span className="icon-tile lg" aria-hidden><LinkIcon size={24} /></span>
          <div className="stack-sm" style={{ flex: "1 1 320px", gap: 4 }}>
            <h2>Live lookups</h2>
            <span className="small muted">
              Connect your own booking or order system through MCP so {agent} can check stock, exact prices or a customer&apos;s order before it answers.
              For now it can only <strong>read</strong>; tools that change things (book, cancel, refund) stay off.
            </span>
          </div>
        </div>

        {data.connections.map((c) => {
          const tools = data.tools.filter((t) => t.connection_id === c.id);
          const active = c.status === "active";
          return (
            <div className="card conn" key={c.id}>
              <div className="conn-top">
                <div>
                  <div className="row" style={{ gap: 8 }}>
                    <h2>{c.name}</h2>
                    <span className={`chip ${active ? "chip-ok" : ""}`}>{active ? "Active" : "Paused"}</span>
                  </div>
                  <span className="tiny muted" style={{ overflowWrap: "anywhere" }}>{c.url}{c.server_name ? ` · ${c.server_name}` : ""} · last checked {when(c.last_checked_at)}</span>
                </div>
                {editor && (
                  <div className="row" style={{ gap: 8 }}>
                    <form action={refreshServer.bind(null, businessId, c.id)}><button type="submit" className="quiet small-button">Check for changes</button></form>
                    <form action={setConnectionActive.bind(null, businessId, c.id, !active)}><button type="submit" className="secondary small-button">{active ? "Pause" : "Resume"}</button></form>
                    <form action={deleteConnection.bind(null, businessId, c.id)}><button type="submit" className="danger-text small-button">Remove</button></form>
                  </div>
                )}
              </div>
              <div className="conn-body">
                {c.last_error && <p className="notice danger" role="alert">{c.last_error}</p>}
                {tools.length === 0 ? (
                  <p className="empty">The server didn&apos;t list any tools.</p>
                ) : (
                  <ul className="plain">
                    {tools.map((t) => {
                      const changed = t.enabled && t.approved_hash !== t.definition_hash;
                      const live = active && t.enabled && t.read_only && !changed;
                      return (
                        <li key={t.id} className="tool-row">
                          <div>
                            <div className="row" style={{ gap: 8 }}>
                              <strong>{t.title || t.name}</strong>
                              <code className="tiny muted">{t.name}</code>
                              {t.read_only ? <span className="chip">Read-only</span> : <span className="chip">Changes data · later</span>}
                              {live && <span className="chip chip-ok">On</span>}
                            </div>
                            {t.description && <p className="small muted">{t.description}</p>}
                            {changed && <p className="small error">The server changed this tool since you turned it on. Review it and turn it on again.</p>}
                            {live && editor && (
                              <form action={setToolPurpose.bind(null, businessId, t.id)} className="tool-purpose">
                                <label htmlFor={`purpose-${t.id}`} className="tiny muted">Used for</label>
                                <select id={`purpose-${t.id}`} name="purpose" defaultValue={t.purpose}>
                                  <option value="lookup">Looking things up</option>
                                  <option value="checkout">Checkout link</option>
                                  <option value="payment_status">Payment check</option>
                                </select>
                                <button type="submit" className="quiet small-button">Save</button>
                              </form>
                            )}
                            {live && !editor && t.purpose !== "lookup" && (
                              <p className="small muted">Used for: {t.purpose === "checkout" ? "checkout link" : "payment check"}</p>
                            )}
                          </div>
                          {editor && t.read_only && (
                            <form action={setToolEnabled.bind(null, businessId, t.id, !live)}>
                              <button type="submit" className={live ? "secondary small-button" : "small-button"}>{live ? "Turn off" : changed ? "Approve change" : "Turn on"}</button>
                            </form>
                          )}
                          {!editor && <span className="chip">{live ? "On" : "Off"}</span>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          );
        })}

        {editor ? (
          <div className="card">
            <div className="card-head"><div><h2>Connect a system</h2><p>Your developer gives you the MCP address and, if needed, a token.</p></div></div>
            <ConnectForm action={connectServer.bind(null, businessId)} />
          </div>
        ) : (
          <p className="small muted">Only the owner or an admin can connect systems.</p>
        )}

        <div className="note">
          <strong>{Agent} never takes payment</strong>
          <span>
            To let customers pay, mark the tool that makes a link to your own checkout as <strong>Checkout link</strong>: {agent} sends that link with the order filled in,
            and the customer pays through your usual gateway. Mark a tool that checks a payment as <strong>Payment check</strong> so {agent} can confirm when a customer says
            they&apos;ve paid. Without these, a teammate takes over when the customer is ready to pay.
          </span>
        </div>
      </section>

      <section className="stack" aria-labelledby="bt-h">
        <div className="section-label">
          <p className="eyebrow">Built into {agent}</p>
          <h2 id="bt-h">Always on. These aren&apos;t connections, so they don&apos;t count as lookups.</h2>
        </div>
        <div className="builtin">
          <div><strong>Price quotes</strong><span>From your catalogue and delivery fees</span></div>
          <div><strong>Order requests</strong><span>Collects order details and passes them to you</span></div>
          <div><strong>Hand to a person</strong><span>Pauses the chat and alerts you</span></div>
        </div>
      </section>

      {data.calls.length > 0 && (
        <section className="card">
          <h2>Recent lookups</h2>
          <ul className="plain">
            {data.calls.map((c) => (
              <li key={c.id} className="small">
                <div className="row between">
                  <span><code>{c.tool_name}</code> {c.ok ? "" : <span className="chip chip-danger">Failed</span>}</span>
                  <span className="muted tiny">{when(c.created_at)} · <span className="mono">{c.duration_ms} ms</span></span>
                </div>
                {c.result_preview && <p className="muted tiny" style={{ marginTop: 4, whiteSpace: "pre-wrap", maxHeight: 80, overflow: "hidden" }}>{c.result_preview}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

const MODE_LABEL: Record<string, string> = {
  coexistence: "Shared with WhatsApp Business app",
  api_only: `${BRAND} only`,
  test: "Test first: replies only to listed numbers",
};

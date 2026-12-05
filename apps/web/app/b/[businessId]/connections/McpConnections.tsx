import type { Tx } from "@sa/db";
import { connectServer, deleteConnection, refreshServer, setConnectionActive, setToolEnabled, setToolPurpose } from "./actions";
import { ConnectForm } from "./ConnectForm";

const when = (d: unknown) =>
  d ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(new Date(d as string | Date)) : "never";

/** The business's MCP connections and their tools. Run inside tenant(). */
export async function loadMcp(trx: Tx) {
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
  return { connections, tools };
}

type Mcp = Awaited<ReturnType<typeof loadMcp>>;

/**
 * Connected systems (one card each, with their tools to turn on) and the
 * "Connect a system" form. Shown on Connections and on the Products step.
 */
export function McpConnections({ businessId, editor, connections, tools: allTools }: { businessId: string; editor: boolean } & Mcp) {
  return (
    <>
      {connections.map((c) => {
        const tools = allTools.filter((t) => t.connection_id === c.id);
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
    </>
  );
}

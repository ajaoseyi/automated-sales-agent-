import Link from "next/link";
import { canEdit, requireMember, tenant } from "@/lib/session";
import { connectServer, deleteConnection, refreshServer, setConnectionActive, setToolEnabled } from "./actions";
import { ConnectForm } from "./ConnectForm";

export const dynamic = "force-dynamic";

const when = (d: unknown) =>
  d ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(new Date(d as string | Date)) : "never";

export default async function ConnectionsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { role } = await requireMember(businessId);
  const editor = canEdit(role);

  const data = await tenant(businessId, async (trx) => {
    const business = await trx.selectFrom("businesses").select("name").where("id", "=", businessId).executeTakeFirstOrThrow();
    const connections = await trx
      .selectFrom("mcp_connections")
      .select(["id", "name", "url", "status", "server_name", "last_checked_at", "last_error"])
      .orderBy("created_at")
      .execute();
    const tools = await trx
      .selectFrom("mcp_tools")
      .select(["id", "connection_id", "name", "title", "description", "read_only", "enabled", "definition_hash", "approved_hash"])
      .orderBy("name")
      .execute();
    const calls = await trx
      .selectFrom("tool_calls")
      .select(["id", "tool_name", "ok", "duration_ms", "created_at", "result_preview"])
      .orderBy("created_at", "desc")
      .limit(15)
      .execute();
    return { business, connections, tools, calls };
  });

  return (
    <main className="container">
      <p className="crumbs"><Link href={`/b/${businessId}`}>← {data.business.name}</Link></p>
      <div className="card">
        <h1>Connected systems</h1>
        <p className="muted">
          Connect your own booking or order system through MCP so the agent can look things up live: what&apos;s available, exact prices,
          a customer&apos;s booking. For now the agent can only <strong>read</strong>; tools that change things (book, cancel, refund) stay off.
        </p>
      </div>

      {data.connections.map((c) => {
        const tools = data.tools.filter((t) => t.connection_id === c.id);
        const active = c.status === "active";
        return (
          <div className="card" key={c.id}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <h2 style={{ marginBottom: 2 }}>{c.name}</h2>
                <p className="muted small" style={{ margin: 0 }}>{c.url}{c.server_name ? ` · ${c.server_name}` : ""}</p>
              </div>
              <span className="badge">{active ? "active" : "paused"}</span>
            </div>
            <p className="small muted">Last checked {when(c.last_checked_at)}</p>
            {c.last_error && <p className="error small" role="alert">{c.last_error}</p>}

            {tools.length === 0 ? (
              <p className="empty muted">The server didn&apos;t list any tools.</p>
            ) : (
              <ul className="plain">
                {tools.map((t) => {
                  const changed = t.enabled && t.approved_hash !== t.definition_hash;
                  const live = active && t.enabled && t.read_only && !changed;
                  return (
                    <li key={t.id} className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <strong>{t.title || t.name}</strong> <code className="small muted">{t.name}</code>{" "}
                        {t.read_only ? <span className="badge">read-only</span> : <span className="badge">changes data · later</span>}
                        {t.description && <p className="small muted" style={{ margin: "4px 0 0" }}>{t.description}</p>}
                        {changed && <p className="small error" style={{ margin: "4px 0 0" }}>The server changed this tool since you turned it on. Review it and turn it on again.</p>}
                      </div>
                      {editor && t.read_only && (
                        <form action={setToolEnabled.bind(null, businessId, t.id, !live)}>
                          <button type="submit" className={live ? "secondary small-button" : "small-button"}>{live ? "Turn off" : changed ? "Approve change" : "Turn on"}</button>
                        </form>
                      )}
                      {!editor && <span className="badge">{live ? "on" : "off"}</span>}
                    </li>
                  );
                })}
              </ul>
            )}

            {editor && (
              <div className="row" style={{ marginTop: 12 }}>
                <form action={refreshServer.bind(null, businessId, c.id)}><button type="submit" className="secondary small-button">Check for changes</button></form>
                <form action={setConnectionActive.bind(null, businessId, c.id, !active)}><button type="submit" className="secondary small-button">{active ? "Pause" : "Resume"}</button></form>
                <form action={deleteConnection.bind(null, businessId, c.id)}><button type="submit" className="icon-button small">Remove</button></form>
              </div>
            )}
          </div>
        );
      })}

      {editor ? (
        <div className="card">
          <h2>Connect a server</h2>
          <ConnectForm action={connectServer.bind(null, businessId)} />
        </div>
      ) : (
        <p className="muted small">Only the owner or an admin can connect systems.</p>
      )}

      {data.calls.length > 0 && (
        <div className="card">
          <h2>Recent lookups</h2>
          <ul className="plain">
            {data.calls.map((c) => (
              <li key={c.id} className="small">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span><code>{c.tool_name}</code> {c.ok ? "" : <span className="error">failed</span>}</span>
                  <span className="muted">{when(c.created_at)} · {c.duration_ms} ms</span>
                </div>
                {c.result_preview && <p className="muted" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", maxHeight: 80, overflow: "hidden" }}>{c.result_preview}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}

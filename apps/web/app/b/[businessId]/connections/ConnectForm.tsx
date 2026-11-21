"use client";
import { useActionState } from "react";
import type { ConnectState } from "./actions";

export function ConnectForm({ action }: { action: (prev: ConnectState, fd: FormData) => Promise<ConnectState> }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="stack">
      <fieldset className="bare" disabled={pending}>
        <div className="stack">
          <div className="field">
            <label htmlFor="mcp-name">Name</label>
            <input id="mcp-name" name="name" required minLength={2} maxLength={60} placeholder="e.g. Bookings system" />
          </div>
          <div className="field">
            <label htmlFor="mcp-url">Server URL</label>
            <input id="mcp-url" name="url" type="url" required maxLength={500} placeholder="https://api.example.com/v1/mcp" />
            <p className="hint">The MCP endpoint your developer gives you (Streamable HTTP).</p>
          </div>
          <div className="field">
            <label htmlFor="mcp-token">Access token</label>
            <input id="mcp-token" name="token" type="password" autoComplete="off" maxLength={500} placeholder="Leave empty if the server doesn't need one" />
            <p className="hint">Stored encrypted. Sent only to this server.</p>
          </div>
        </div>
      </fieldset>
      {state.error && <p className="notice danger" role="alert">{state.error}</p>}
      {state.ok && <p className="notice ok" role="status">{state.ok}</p>}
      <button type="submit" disabled={pending} style={{ alignSelf: "flex-start" }}>{pending ? "Connecting…" : "Connect and find tools"}</button>
    </form>
  );
}

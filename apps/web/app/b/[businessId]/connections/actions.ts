"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sql, type Tx } from "@sa/db";
import { checkServerUrl, discover, McpUrlError, openToken, sealToken, type Discovery } from "@sa/mcp";
import { NotAllowedError, requireEditor, tenant } from "@/lib/session";

export interface ConnectState {
  error?: string;
  ok?: string;
}

class UserError extends Error {}

const MAX_CONNECTIONS = 5;
const Id = z.string().uuid();

const Connect = z.object({
  name: z.string().trim().min(2, "Give the connection a name.").max(60, "Name is too long (max 60 characters)."),
  url: z.string().trim().min(8, "Add the server URL.").max(500),
  token: z.string().trim().max(500, "That token is too long."),
});

const friendly = (e: unknown) =>
  e instanceof McpUrlError
    ? e.message
    : `Couldn't connect to the server${e instanceof Error && e.message ? `: ${e.message.slice(0, 200)}` : "."} Check the URL and token.`;

/** Insert or update the tool snapshot. Changed tools keep their approval hash, so they drop out until re-approved. */
async function saveDiscovery(trx: Tx, businessId: string, connectionId: string, d: Discovery) {
  const existing = await trx.selectFrom("mcp_tools").select(["id", "name"]).where("connection_id", "=", connectionId).execute();
  const listed = new Set(d.tools.map((t) => t.name));
  const gone = existing.filter((t) => !listed.has(t.name)).map((t) => t.id);
  if (gone.length) await trx.deleteFrom("mcp_tools").where("id", "in", gone).execute();
  for (const t of d.tools) {
    const values = { title: t.title, description: t.description, input_schema: JSON.stringify(t.inputSchema), read_only: t.readOnly, definition_hash: t.hash };
    await trx
      .insertInto("mcp_tools")
      .values({ business_id: businessId, connection_id: connectionId, name: t.name, ...values })
      .onConflict((oc) => oc.columns(["connection_id", "name"]).doUpdateSet({ ...values, updated_at: sql`now()` }))
      .execute();
  }
  // A tool the server no longer marks read-only is switched off.
  await trx.updateTable("mcp_tools").set({ enabled: false }).where("connection_id", "=", connectionId).where("read_only", "=", false).execute();
  await trx
    .updateTable("mcp_connections")
    .set({ server_name: d.serverName, server_instructions: d.instructions, last_checked_at: sql`now()`, last_error: null, updated_at: sql`now()` })
    .where("id", "=", connectionId)
    .execute();
}

export async function connectServer(businessId: string, _prev: ConnectState, fd: FormData): Promise<ConnectState> {
  let v: z.infer<typeof Connect>;
  let d: Discovery;
  try {
    await requireEditor(businessId);
    v = Connect.parse({ name: fd.get("name") ?? "", url: fd.get("url") ?? "", token: fd.get("token") ?? "" });
    const url = (await checkServerUrl(v.url)).toString();
    v = { ...v, url };
    // Network call outside any transaction.
    d = await discover({ url, token: v.token || null });
  } catch (e) {
    if (e instanceof NotAllowedError) return { error: e.message };
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Some fields aren't valid." };
    return { error: friendly(e) };
  }
  try {
    await tenant(businessId, async (trx) => {
      const { n } = await trx.selectFrom("mcp_connections").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
      if (Number(n) >= MAX_CONNECTIONS) throw new UserError(`You can connect up to ${MAX_CONNECTIONS} servers.`);
      const dupe = await trx.selectFrom("mcp_connections").select("id").where("url", "=", v.url).executeTakeFirst();
      if (dupe) throw new UserError("That server is already connected.");
      const id = randomUUID();
      await trx
        .insertInto("mcp_connections")
        .values({ id, business_id: businessId, name: v.name, url: v.url, auth_token_encrypted: v.token ? sealToken(businessId, id, v.token) : null })
        .execute();
      await saveDiscovery(trx, businessId, id, d);
    });
  } catch (e) {
    if (e instanceof NotAllowedError || e instanceof UserError) return { error: e.message };
    console.error("[connections] save failed:", e instanceof Error ? e.message : e);
    return { error: "Couldn't save the connection. Please try again." };
  }
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
  const readOnly = d.tools.filter((t) => t.readOnly).length;
  return { ok: `Connected. Found ${d.tools.length} tool${d.tools.length === 1 ? "" : "s"} (${readOnly} read-only). Turn on the ones the agent may use.` };
}

/** Re-list the server's tools. A tool whose description or inputs changed stops being used until it's approved again. */
export async function refreshServer(businessId: string, connectionId: string): Promise<void> {
  await requireEditor(businessId);
  Id.parse(connectionId);
  const conn = await tenant(businessId, (trx) =>
    trx.selectFrom("mcp_connections").select(["id", "url", "auth_token_encrypted"]).where("id", "=", connectionId).executeTakeFirst(),
  );
  if (!conn) return;
  let d: Discovery | null = null;
  let error: string | null = null;
  try {
    d = await discover({ url: conn.url, token: openToken(businessId, conn.id, conn.auth_token_encrypted) });
  } catch (e) {
    error = friendly(e);
  }
  await tenant(businessId, async (trx) => {
    if (d) await saveDiscovery(trx, businessId, conn.id, d);
    else await trx.updateTable("mcp_connections").set({ last_checked_at: sql`now()`, last_error: error, updated_at: sql`now()` }).where("id", "=", conn.id).execute();
  });
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
}

/** Turn a tool on (approving its current definition) or off. Only read-only tools can be turned on for now. */
export async function setToolEnabled(businessId: string, toolId: string, enabled: boolean): Promise<void> {
  await requireEditor(businessId);
  Id.parse(toolId);
  await tenant(businessId, async (trx) => {
    if (!enabled) {
      await trx.updateTable("mcp_tools").set({ enabled: false, updated_at: sql`now()` }).where("id", "=", toolId).execute();
      return;
    }
    await trx
      .updateTable("mcp_tools")
      .set({ enabled: true, approved_hash: sql`definition_hash`, updated_at: sql`now()` })
      .where("id", "=", toolId)
      .where("read_only", "=", true)
      .execute();
  });
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
}

const Purpose = z.enum(["lookup", "checkout", "payment_status"]);

/**
 * What an approved tool is for. "checkout": it returns a link to the business's
 * own checkout with the order pre-selected; the agent may only call it after
 * ready_to_pay. "payment_status": it checks whether a payment went through.
 * The app itself never takes money.
 */
export async function setToolPurpose(businessId: string, toolId: string, fd: FormData): Promise<void> {
  await requireEditor(businessId);
  Id.parse(toolId);
  const purpose = Purpose.parse(fd.get("purpose"));
  await tenant(businessId, (trx) => trx.updateTable("mcp_tools").set({ purpose, updated_at: sql`now()` }).where("id", "=", toolId).execute());
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
}

export async function setConnectionActive(businessId: string, connectionId: string, active: boolean): Promise<void> {
  await requireEditor(businessId);
  Id.parse(connectionId);
  await tenant(businessId, (trx) =>
    trx.updateTable("mcp_connections").set({ status: active ? "active" : "disabled", updated_at: sql`now()` }).where("id", "=", connectionId).execute(),
  );
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
}

export async function deleteConnection(businessId: string, connectionId: string): Promise<void> {
  await requireEditor(businessId);
  Id.parse(connectionId);
  await tenant(businessId, (trx) => trx.deleteFrom("mcp_connections").where("id", "=", connectionId).execute());
  revalidatePath(`/b/${businessId}`, "layout"); // Connections and the Products step
}

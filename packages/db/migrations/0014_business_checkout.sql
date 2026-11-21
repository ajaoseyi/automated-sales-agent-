-- Up Migration
-- The app never takes money. Customers pay on the business's own checkout,
-- through the gateway the business already uses:
--  * the mock payment page (/pay/<orderId>) and its public order lookup go;
--  * the owner marks which of their MCP tools makes checkout links and which
--    checks whether a payment went through. The agent may only call a
--    checkout tool after the order was priced from the catalog and cleared
--    against the owner's approval threshold (ready_to_pay).
-- orders stays as the record of what was agreed in chat; payment_link now holds
-- the business's own checkout link that was sent (null when a teammate took
-- over at the payment step).
drop function if exists app.resolve_order(uuid);

create type mcp_tool_purpose as enum ('lookup', 'checkout', 'payment_status');
alter table mcp_tools add column purpose mcp_tool_purpose not null default 'lookup';

-- Down Migration
alter table mcp_tools drop column if exists purpose;
drop type if exists mcp_tool_purpose;

create function app.resolve_order(p_order uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select business_id from orders where id = p_order
$$;
revoke all on function app.resolve_order(uuid) from public;
grant execute on function app.resolve_order(uuid) to app_rw;

-- Up Migration
-- M5: the mock payment page (/pay/<orderId>) is public: it knows only the
-- order id (an unguessable uuid in the payment link). This resolves that id to
-- its business so the page can then work as the system actor for that
-- business only (RLS applies from there).
create function app.resolve_order(p_order uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select business_id from orders where id = p_order
$$;
revoke all on function app.resolve_order(uuid) from public;
grant execute on function app.resolve_order(uuid) to app_rw;

-- Down Migration
drop function if exists app.resolve_order(uuid);

-- Up Migration
--
-- Row-level security. The app connects as a login role that inherits app_rw:
-- NOBYPASSRLS, owns no tables. Tables are owned by the migration (owner) role,
-- which is never used by the running app.
--
-- Actors (set per transaction by withTenant / withSystem in @sa/db):
--   user   : a signed-in dashboard user; access requires a membership row.
--   system : worker jobs + channel router; scoped to one business, never
--            allowed to write sensitive tables (prices, limits, bank, team).

-- --- helpers -----------------------------------------------------------------
-- SECURITY DEFINER so it can read memberships without recursing into its RLS.
create function app.member_role(b uuid) returns member_role
  language sql stable security definer set search_path = public, pg_temp
  as $$ select role from public.memberships where business_id = b and user_id = app.user_id() $$;

-- Row belongs to the business set on this transaction AND caller may see it.
create function app.can_read(b uuid) returns boolean
  language sql stable
  as $$
    select b is not null and b = app.business_id() and case app.actor()
      when 'system' then true
      when 'user'   then app.member_role(b) is not null
      else false end
  $$;

create function app.can_write(b uuid, roles member_role[], allow_system boolean) returns boolean
  language sql stable
  as $$
    select b is not null and b = app.business_id() and case app.actor()
      when 'system' then allow_system
      when 'user'   then coalesce(app.member_role(b) = any(roles), false)
      else false end
  $$;

-- --- enable RLS on every business-scoped table ----------------------------------
alter table businesses          enable row level security;
alter table memberships         enable row level security;
alter table products            enable row level security;
alter table delivery_zones      enable row level security;
alter table business_limits     enable row level security;
alter table bank_details        enable row level security;
alter table documents           enable row level security;
alter table profile_versions    enable row level security;
alter table protocol_cards      enable row level security;
alter table escalation_rules    enable row level security;
alter table interview_sessions  enable row level security;
alter table interview_messages  enable row level security;
alter table customers           enable row level security;
alter table conversations       enable row level security;
alter table messages            enable row level security;
alter table orders              enable row level security;
alter table sandbox_links       enable row level security;
alter table usage_events        enable row level security;
alter table audit_log           enable row level security;

-- --- businesses ------------------------------------------------------------------
-- A user may list every business they belong to (business switcher), even
-- before app.business_id is set. Creation goes through app.create_business().
create policy businesses_read on businesses for select
  using (app.can_read(id) or (app.actor() = 'user' and app.member_role(id) is not null));
create policy businesses_update on businesses for update
  using (app.can_write(id, '{owner,admin}', false))
  with check (app.can_write(id, '{owner,admin}', false));
create policy businesses_delete on businesses for delete
  using (app.can_write(id, '{owner}', false));

-- --- memberships -------------------------------------------------------------------
create policy memberships_read on memberships for select
  using (app.can_read(business_id) or (app.actor() = 'user' and user_id = app.user_id()));
-- Owners manage anyone; admins manage team members only.
create policy memberships_insert on memberships for insert
  with check (app.can_write(business_id, '{owner}', false)
           or (app.can_write(business_id, '{admin}', false) and role = 'team_member'));
create policy memberships_update on memberships for update
  using (app.can_write(business_id, '{owner}', false))
  with check (app.can_write(business_id, '{owner}', false));
create policy memberships_delete on memberships for delete
  using (app.can_write(business_id, '{owner}', false)
      or (app.can_write(business_id, '{admin}', false) and role = 'team_member'));

-- --- catalog, delivery, limits (owner/admin; never system) -------------------------
create policy products_read on products for select using (app.can_read(business_id));
create policy products_write on products for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

create policy delivery_zones_read on delivery_zones for select using (app.can_read(business_id));
create policy delivery_zones_write on delivery_zones for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

-- System may READ limits (check_discount runs server-side) but never write.
create policy business_limits_read on business_limits for select using (app.can_read(business_id));
create policy business_limits_write on business_limits for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

-- Bank details: members can view, only the owner changes, system can't even read.
create policy bank_details_read on bank_details for select
  using (app.can_read(business_id) and app.actor() = 'user');
create policy bank_details_write on bank_details for all
  using (app.can_write(business_id, '{owner}', false))
  with check (app.can_write(business_id, '{owner}', false));

-- --- documents -----------------------------------------------------------------------
create policy documents_read on documents for select using (app.can_read(business_id));
create policy documents_insert on documents for insert
  with check (app.can_write(business_id, '{owner,admin}', false));
create policy documents_update on documents for update
  using (app.can_write(business_id, '{owner,admin}', true))
  with check (app.can_write(business_id, '{owner,admin}', true));
create policy documents_delete on documents for delete
  using (app.can_write(business_id, '{owner,admin}', false));

-- --- profile versions, cards, rules ---------------------------------------------------
-- System (extraction/interview jobs) may only create/edit DRAFTS. Approval is human.
create policy profile_versions_read on profile_versions for select using (app.can_read(business_id));
create policy profile_versions_admin on profile_versions for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));
create policy profile_versions_system on profile_versions for all
  using (app.can_write(business_id, '{}', true) and status = 'draft')
  with check (app.can_write(business_id, '{}', true) and status = 'draft');

create policy protocol_cards_read on protocol_cards for select using (app.can_read(business_id));
create policy protocol_cards_admin on protocol_cards for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));
create policy protocol_cards_system on protocol_cards for all
  using (app.can_write(business_id, '{}', true) and status = 'draft')
  with check (app.can_write(business_id, '{}', true) and status = 'draft');

create policy escalation_rules_read on escalation_rules for select using (app.can_read(business_id));
create policy escalation_rules_admin on escalation_rules for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));
create policy escalation_rules_system on escalation_rules for insert
  with check (app.can_write(business_id, '{}', true)
              and source = 'suggested' and status = 'draft' and enabled = false
              and escalation_contact is null);

-- --- interview ----------------------------------------------------------------------
create policy interview_sessions_read on interview_sessions for select using (app.can_read(business_id));
create policy interview_sessions_write on interview_sessions for all
  using (app.can_write(business_id, '{owner,admin}', true))
  with check (app.can_write(business_id, '{owner,admin}', true));
create policy interview_messages_read on interview_messages for select using (app.can_read(business_id));
create policy interview_messages_write on interview_messages for all
  using (app.can_write(business_id, '{owner,admin}', true))
  with check (app.can_write(business_id, '{owner,admin}', true));

-- --- customers, conversations, messages, orders ------------------------------------
-- Every member (incl. team_member) may take over chats, reply, update orders.
create policy customers_read on customers for select using (app.can_read(business_id));
create policy customers_write on customers for insert
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy customers_update on customers for update
  using (app.can_write(business_id, '{owner,admin,team_member}', true))
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy customers_delete on customers for delete
  using (app.can_write(business_id, '{owner,admin}', false));

create policy conversations_read on conversations for select using (app.can_read(business_id));
create policy conversations_insert on conversations for insert
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy conversations_update on conversations for update
  using (app.can_write(business_id, '{owner,admin,team_member}', true))
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy conversations_delete on conversations for delete
  using (app.can_write(business_id, '{owner,admin}', false));

create policy messages_read on messages for select using (app.can_read(business_id));
create policy messages_insert on messages for insert
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy messages_delete on messages for delete
  using (app.can_write(business_id, '{owner,admin}', false));

create policy orders_read on orders for select using (app.can_read(business_id));
create policy orders_insert on orders for insert
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));
create policy orders_update on orders for update
  using (app.can_write(business_id, '{owner,admin,team_member}', true))
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));

-- --- sandbox links -------------------------------------------------------------------
create policy sandbox_links_read on sandbox_links for select using (app.can_read(business_id));
create policy sandbox_links_write on sandbox_links for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

-- --- usage & audit (append-only) -----------------------------------------------------
create policy usage_events_read on usage_events for select using (app.can_read(business_id));
create policy usage_events_insert on usage_events for insert
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));

create policy audit_log_read on audit_log for select
  using (app.can_read(business_id) and app.actor() = 'user');
-- No insert policy: rows are written only by the SECURITY DEFINER trigger below.

-- --- privileged operations (SECURITY DEFINER, each checks the caller) ---------------
create function app.create_business(p_name text, p_category text default null) returns uuid
  language plpgsql security definer set search_path = public, pg_temp
  as $$
  declare b uuid;
  begin
    if app.actor() <> 'user' or app.user_id() is null then
      raise exception 'not authenticated' using errcode = '42501';
    end if;
    insert into businesses(name, category) values (p_name, p_category) returning id into b;
    -- Make the new business the current one so audit/trigger rows attribute correctly.
    perform set_config('app.business_id', b::text, true);
    insert into memberships(business_id, user_id, role) values (b, app.user_id(), 'owner');
    insert into business_limits(business_id) values (b);
    return b;
  end $$;

-- Removing a member revokes access immediately: membership row gone (RLS does
-- the rest) and every session of that user is deleted.
create function app.remove_member(b uuid, target text) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
  declare mine member_role; theirs member_role;
  begin
    if app.actor() <> 'user' or b is distinct from app.business_id() then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    mine := app.member_role(b);
    select role into theirs from memberships where business_id = b and user_id = target;
    if theirs is null then return; end if;
    if not (mine = 'owner' or (mine = 'admin' and theirs = 'team_member')) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if theirs = 'owner' and (select count(*) from memberships where business_id = b and role = 'owner') <= 1 then
      raise exception 'cannot remove the last owner' using errcode = '42501';
    end if;
    delete from memberships where business_id = b and user_id = target;
    delete from session where "userId" = target;
  end $$;

-- Sandbox demo links: resolve sha256(token) -> business id, without exposing the table.
create function app.resolve_sandbox_token(p_token_hash text) returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select business_id from sandbox_links where token_hash = p_token_hash and revoked_at is null $$;

-- --- audit trigger for sensitive tables -----------------------------------------------
create function app.audit() returns trigger
  language plpgsql security definer set search_path = public, pg_temp
  as $$
  declare
    rec jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
    b uuid := case when tg_table_name = 'businesses' then (rec->>'id')::uuid else (rec->>'business_id')::uuid end;
    before_j jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'data_key_encrypted' - 'search' end;
    after_j  jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'data_key_encrypted' - 'search' end;
  begin
    -- Skip rows cascading from a business that is being deleted.
    if not exists (select 1 from businesses where id = b) then
      return null;
    end if;
    if tg_op = 'UPDATE' and before_j = after_j then
      return null;
    end if;
    insert into audit_log(business_id, actor, action, object, object_id, before, after)
    values (b, coalesce(app.user_id(), app.actor()), tg_op, tg_table_name,
            coalesce(rec->>'id', rec->>'user_id', b::text), before_j, after_j);
    return null;
  end $$;

create trigger audit_businesses       after insert or update or delete on businesses       for each row execute function app.audit();
create trigger audit_memberships      after insert or update or delete on memberships      for each row execute function app.audit();
create trigger audit_products         after insert or update or delete on products         for each row execute function app.audit();
create trigger audit_delivery_zones   after insert or update or delete on delivery_zones   for each row execute function app.audit();
create trigger audit_business_limits  after insert or update or delete on business_limits  for each row execute function app.audit();
create trigger audit_bank_details     after insert or update or delete on bank_details     for each row execute function app.audit();
create trigger audit_escalation_rules after insert or update or delete on escalation_rules for each row execute function app.audit();

-- --- grants -------------------------------------------------------------------------
grant select, insert, update, delete on
  businesses, memberships, products, delivery_zones, business_limits, bank_details,
  documents, profile_versions, protocol_cards, escalation_rules, interview_sessions,
  interview_messages, customers, conversations, messages, orders, sandbox_links
  to app_rw;
grant select, insert on usage_events to app_rw;      -- append-only
grant select on audit_log to app_rw;                 -- written by trigger only
grant select on situations to app_rw;                -- global reference data
grant select, insert, update on llm_daily_usage to app_rw;
grant usage on all sequences in schema public to app_rw;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to app_rw;

-- Down Migration
drop trigger if exists audit_escalation_rules on escalation_rules;
drop trigger if exists audit_bank_details on bank_details;
drop trigger if exists audit_business_limits on business_limits;
drop trigger if exists audit_delivery_zones on delivery_zones;
drop trigger if exists audit_products on products;
drop trigger if exists audit_memberships on memberships;
drop trigger if exists audit_businesses on businesses;
drop function if exists app.audit(), app.resolve_sandbox_token(text), app.remove_member(uuid, text),
  app.create_business(text, text), app.can_write(uuid, member_role[], boolean), app.can_read(uuid),
  app.member_role(uuid) cascade;

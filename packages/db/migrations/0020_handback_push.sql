-- Up Migration
-- 1. Automatic hand-back: a paused chat nobody answers gets a reminder at 12 h
--    and goes back to the AI 2 h later, unless the chat has clearly ended.
-- 2. Web Push: alerts on teammates' phones and laptops even with the dashboard closed.

alter table conversations
  -- Why the AI is off: the agent escalated, or a person took over / turned it off.
  add column paused_by text check (paused_by in ('escalation', 'person')),
  -- When the "no reply for 12 hours" reminder went out (null: not sent for this pause).
  add column handback_reminded_at timestamptz,
  -- When the 12-hour check found the chat had clearly ended (no reminder, no take-over).
  -- A newer customer message restarts the clock.
  add column handback_ended_at timestamptz;

update conversations set paused_by = 'escalation' where status = 'paused_for_human' and paused_by is null;

-- Paused chats due for the 12-hour check or the take-over, across every business.
-- The sweep runs with no business selected, so this is SECURITY DEFINER; it
-- returns ids only, and the worker then works each one under its own business.
--   activity = later of: paused, a teammate's last message, and (for chats
--   judged ended) the customer's last message.
create function app.handback_due(p_remind_hours int, p_takeover_hours int, p_limit int)
  returns table (business_id uuid, conversation_id uuid, stage text)
  language sql stable security definer set search_path = public, pg_temp
  as $$
    with c as (
      select c.business_id, c.id, c.handback_reminded_at, c.handback_ended_at, c.last_inbound_at,
             greatest(
               c.paused_at,
               (select max(m.created_at) from messages m where m.conversation_id = c.id and m.sender = 'human'),
               case when c.handback_ended_at is not null then c.last_inbound_at end
             ) as activity
      from conversations c
      where c.status = 'paused_for_human'
    )
    select business_id, id,
           case when handback_reminded_at is null then 'remind' else 'takeover' end
    from c
    where activity is not null
      and (
        (handback_reminded_at is null and activity < now() - make_interval(hours => p_remind_hours)
          and (handback_ended_at is null or last_inbound_at > handback_ended_at))
        or (handback_reminded_at is not null and activity < handback_reminded_at
          and handback_reminded_at < now() - make_interval(hours => p_takeover_hours))
      )
    order by activity
    limit p_limit
  $$;
revoke all on function app.handback_due(int, int, int) from public;
grant execute on function app.handback_due(int, int, int) to app_rw;

-- One row per browser / installed app that accepted push.
create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references "user"(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  -- What this device wants: 'handoffs' (chats handed to a person, reminders),
  -- 'mine' (+ new customer messages in chats I'm handling), 'all' (+ any chat a person handles).
  level text not null default 'mine' check (level in ('handoffs', 'mine', 'all')),
  user_agent text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failures int not null default 0
);
create index push_subscriptions_user_idx on push_subscriptions(user_id);
alter table push_subscriptions enable row level security;
-- A user manages their own devices.
create policy push_subscriptions_own on push_subscriptions for all
  using (app.actor() = 'user' and user_id = app.user_id())
  with check (app.actor() = 'user' and user_id = app.user_id());
-- A job for one business may read and prune the devices of that business's members.
create policy push_subscriptions_system_read on push_subscriptions for select
  using (app.actor() = 'system' and exists (select 1 from memberships m where m.user_id = push_subscriptions.user_id and m.business_id = app.business_id()));
create policy push_subscriptions_system_update on push_subscriptions for update
  using (app.actor() = 'system' and exists (select 1 from memberships m where m.user_id = push_subscriptions.user_id and m.business_id = app.business_id()));
create policy push_subscriptions_system_delete on push_subscriptions for delete
  using (app.actor() = 'system' and exists (select 1 from memberships m where m.user_id = push_subscriptions.user_id and m.business_id = app.business_id()));
grant select, insert, update, delete on push_subscriptions to app_rw;

-- A browser's push endpoint belongs to whoever is signed in on it now. If
-- someone else signed in on this browser before, their row for it goes, so
-- their alerts stop arriving here.
create function app.claim_push_endpoint(p_endpoint text) returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
  begin
    if app.actor() <> 'user' or app.user_id() is null then
      raise exception 'sign in first' using errcode = '42501';
    end if;
    delete from push_subscriptions where endpoint = p_endpoint and user_id <> app.user_id();
  end $$;
revoke all on function app.claim_push_endpoint(text) from public;
grant execute on function app.claim_push_endpoint(text) to app_rw;

-- Down Migration
drop function if exists app.claim_push_endpoint(text);
drop table if exists push_subscriptions;
drop function if exists app.handback_due(int, int, int);
alter table conversations
  drop column if exists handback_ended_at,
  drop column if exists handback_reminded_at,
  drop column if exists paused_by;

-- Up Migration
-- Team inbox: teammates read and answer customer chats from the dashboard
-- (numbers connected "Agent only" have no WhatsApp Business app any more).

-- Delivery state of outbound WhatsApp messages. Null: not tracked (inbound
-- messages, test-chat messages, rows from before this migration).
alter table messages
  add column status text check (status in ('pending', 'sent', 'delivered', 'read', 'failed')),
  add column error text,
  add column updated_at timestamptz;

-- Members may update a message only to record its delivery (status ticks,
-- the provider id once sent). What was said and by whom never changes.
create policy messages_update on messages for update
  using (app.can_write(business_id, '{owner,admin,team_member}', true))
  with check (app.can_write(business_id, '{owner,admin,team_member}', true));

create function app.messages_guard() returns trigger
  language plpgsql set search_path = public, pg_temp
  as $$
  begin
    if new.text is distinct from old.text or new.media_ref is distinct from old.media_ref
       or new.sender is distinct from old.sender or new.direction is distinct from old.direction
       or new.sender_user_id is distinct from old.sender_user_id
       or new.conversation_id is distinct from old.conversation_id or new.business_id is distinct from old.business_id
       or (old.channel_message_id is not null and new.channel_message_id is distinct from old.channel_message_id) then
      raise exception 'messages are append-only; only delivery status may change' using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  end $$;
create trigger messages_guard before update on messages for each row
  when (app.actor() in ('user', 'system'))  -- seeds and maintenance scripts set another actor
  execute function app.messages_guard();

-- WhatsApp's 24-hour window: free-form replies are only allowed within 24 h
-- of the customer's last message.
alter table conversations add column last_inbound_at timestamptz;
update conversations c set last_inbound_at = (
  select max(m.created_at) from messages m where m.conversation_id = c.id and m.direction = 'inbound'
);
create index conversations_recent_idx on conversations(business_id, last_message_at desc);

-- Per-user read marker, for unread dots.
create table conversation_reads (
  user_id text not null references "user"(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  business_id uuid not null references businesses(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
alter table conversation_reads enable row level security;
create policy conversation_reads_own on conversation_reads for all
  using (app.actor() = 'user' and user_id = app.user_id() and app.can_read(business_id))
  with check (app.actor() = 'user' and user_id = app.user_id() and app.can_read(business_id));
grant select, insert, update, delete on conversation_reads to app_rw;

-- Explicit audit entries for inbox actions (take over, hand back, human sends):
-- who saw and wrote what matters under Nigeria's Data Protection Act. Written
-- for the current tenant only.
create function app.log_event(p_action text, p_object text, p_object_id text, p_after jsonb)
  returns void
  language plpgsql security definer set search_path = public, pg_temp
  as $$
  begin
    if app.business_id() is null or not app.can_read(app.business_id()) then
      raise exception 'no business in context' using errcode = '42501';
    end if;
    insert into audit_log(business_id, actor, action, object, object_id, before, after)
    values (app.business_id(), coalesce(nullif(app.user_id(), ''), app.actor()), p_action, p_object, p_object_id, null, p_after);
  end $$;
revoke all on function app.log_event(text, text, text, jsonb) from public;
grant execute on function app.log_event(text, text, text, jsonb) to app_rw;

-- Down Migration
drop function if exists app.log_event(text, text, text, jsonb);
drop table if exists conversation_reads;
drop index if exists conversations_recent_idx;
alter table conversations drop column if exists last_inbound_at;
drop trigger if exists messages_guard on messages;
drop function if exists app.messages_guard();
drop policy if exists messages_update on messages;
alter table messages drop column if exists updated_at, drop column if exists error, drop column if exists status;

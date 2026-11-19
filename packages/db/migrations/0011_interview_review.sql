-- Up Migration
-- M4: interview (fills missing situations), review + publish, card embeddings.

-- Situations the owner chose not to answer ("hand these chats to me").
alter table profile_versions add column skipped_situations text[] not null default '{}';

-- Interview: last worker error (shown in the chat), and which situations were skipped.
alter table interview_sessions
  add column skipped text[] not null default '{}',
  add column last_error text;

-- Background jobs may READ reviewed (non-draft) cards and versions of their own
-- business, so merges don't recreate cards the owner already approved/rejected.
-- Writes stay draft-only (policies from 0003). Permissive policies are OR'ed.
create policy protocol_cards_system_read on protocol_cards for select
  using (app.actor() = 'system' and app.can_read(business_id));
create policy profile_versions_system_read on profile_versions for select
  using (app.actor() = 'system' and app.can_read(business_id));

-- Embeddings are written onto APPROVED cards, which the system actor can't
-- update under RLS. This function changes only the two embedding columns, only
-- for a card of the business the job is scoped to.
create function app.set_card_embedding(card uuid, emb text, model text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if app.actor() <> 'system' then raise exception 'set_card_embedding: system jobs only'; end if;
  update protocol_cards set embedding = emb::vector, embedding_model = model
   where id = card and business_id = app.business_id();
  get diagnostics n = row_count;
  return n = 1;
end $$;
revoke all on function app.set_card_embedding(uuid, text, text) from public;
grant execute on function app.set_card_embedding(uuid, text, text) to app_rw;

-- Several messages are written in one transaction (acknowledgement + next
-- question); now() is fixed per transaction, so use the wall clock to keep order.
alter table interview_messages alter column created_at set default clock_timestamp();

-- One active interview per business.
create unique index interview_sessions_one_active on interview_sessions (business_id) where status = 'active';

-- Down Migration
drop index if exists interview_sessions_one_active;
alter table interview_messages alter column created_at set default now();
drop function if exists app.set_card_embedding(uuid, text, text);
drop policy if exists profile_versions_system_read on profile_versions;
drop policy if exists protocol_cards_system_read on protocol_cards;
alter table interview_sessions drop column if exists last_error, drop column if exists skipped;
alter table profile_versions drop column if exists skipped_situations;

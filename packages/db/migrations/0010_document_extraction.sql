-- Up Migration
-- M3: document extraction. Each uploaded document is read by the worker
-- (extract-document), and the per-document results are merged into the draft
-- profile (merge-profile) with a coverage map of what's still missing.

create type extraction_status as enum ('pending', 'processing', 'done', 'failed', 'unsupported');

alter table documents
  add column extraction_status extraction_status not null default 'pending',
  -- Validated result: { situations[], other_rules[], faqs[], tone?, stats }.
  -- Quotes in it are checked against the document text before they are stored.
  add column extraction jsonb,
  add column text_chars integer;

-- Documents uploaded before this migration were never read; they stay 'pending'
-- and are picked up by `pnpm db:extract-pending` (or a Retry in the UI).

-- Doc-derived cards are rebuilt on every merge; this index keeps that delete fast.
create index protocol_cards_by_source on protocol_cards (profile_version_id, source);

-- Next profile version number for a business. Background jobs (actor=system)
-- can only SEE draft versions under RLS, so they can't compute max(version)
-- themselves; this counts all versions but only for a business the caller may read.
create function app.next_profile_version(b uuid) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when app.can_read(b) then coalesce(max(version), 0) + 1 end
  from profile_versions where business_id = b
$$;
revoke all on function app.next_profile_version(uuid) from public;
grant execute on function app.next_profile_version(uuid) to app_rw;

-- Down Migration
drop function if exists app.next_profile_version(uuid);
drop index if exists protocol_cards_by_source;
alter table documents drop column if exists text_chars, drop column if exists extraction, drop column if exists extraction_status;
drop type if exists extraction_status;

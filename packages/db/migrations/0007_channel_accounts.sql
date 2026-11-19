-- Up Migration
-- WhatsApp (and later other channel) numbers connected to a business. A
-- business may have several (branches, sales vs support). Inbound webhooks are
-- routed by the provider's number id (WhatsApp Cloud API: phone_number_id).

create table channel_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  provider text not null default 'whatsapp_cloud',  -- 'whatsapp_cloud' | ...
  external_id text not null,                        -- WhatsApp: phone_number_id
  waba_id text,                                     -- WhatsApp Business Account id
  display_number text,                              -- e.g. +234 801 234 5678
  label text,                                       -- e.g. "Lekki branch"
  mode text not null default 'api_only' check (mode in ('api_only', 'coexistence', 'test')),
  -- Access token: for now one app-wide token in WHATSAPP_ACCESS_TOKEN. Per-business
  -- tokens from Embedded Signup will be added here, encrypted like data keys.
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_id)
);
create index channel_accounts_business_idx on channel_accounts(business_id);

alter table conversations add column channel_account_id uuid references channel_accounts(id) on delete set null;
create index conversations_channel_customer_idx on conversations(business_id, customer_id, channel_account_id, status);

alter table channel_accounts enable row level security;
create policy channel_accounts_read on channel_accounts for select using (app.can_read(business_id));
-- Connecting or removing a number is an owner/admin action; system only reads.
create policy channel_accounts_write on channel_accounts for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

create trigger audit_channel_accounts after insert or update or delete on channel_accounts
  for each row execute function app.audit();

-- Webhook routing: the provider's number id -> business id, before any tenant
-- context exists. Returns null for unknown or disabled numbers.
create function app.resolve_channel_account(p_provider text, p_external_id text) returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select business_id from channel_accounts
        where provider = p_provider and external_id = p_external_id and status = 'active' $$;

grant select, insert, update, delete on channel_accounts to app_rw;
revoke all on function app.resolve_channel_account(text, text) from public;
grant execute on function app.resolve_channel_account(text, text) to app_rw;

-- Down Migration
drop function if exists app.resolve_channel_account(text, text);
drop index if exists conversations_channel_customer_idx;
alter table conversations drop column if exists channel_account_id;
drop table if exists channel_accounts;

-- Up Migration
-- Self-serve WhatsApp: a business connects its own number from the dashboard
-- (Meta Embedded Signup). Each number then carries its own access token, so
-- numbers in different customers' WhatsApp Business Accounts can all send.

alter table channel_accounts
  -- Business token from Embedded Signup, sealed with STORAGE_MASTER_KEY
  -- (AES-256-GCM) and bound to business + channel account id. Null: the number
  -- was linked by hand (db:link-whatsapp) and sends with WHATSAPP_ACCESS_TOKEN.
  add column access_token_encrypted bytea,
  add column connected_via text not null default 'manual' check (connected_via in ('manual', 'embedded_signup')),
  add column verified_name text,  -- the WhatsApp display name Meta approved
  add column last_error text;

-- 'disabled' = paused by the business (token kept, resume any time);
-- 'disconnected' = our app unsubscribed and the token was deleted.
alter table channel_accounts drop constraint channel_accounts_status_check;
alter table channel_accounts add constraint channel_accounts_status_check check (status in ('active', 'disabled', 'disconnected'));

-- Which business owns a number, whatever its status. RLS hides other
-- businesses' rows, so connecting checks this first: a number already linked
-- to another business is refused instead of silently moved.
create function app.channel_account_owner(p_provider text, p_external_id text) returns uuid
  language sql stable security definer set search_path = public, pg_temp
  as $$ select business_id from channel_accounts where provider = p_provider and external_id = p_external_id $$;

revoke all on function app.channel_account_owner(text, text) from public;
grant execute on function app.channel_account_owner(text, text) to app_rw;

-- Down Migration
drop function if exists app.channel_account_owner(text, text);
update channel_accounts set status = 'disabled' where status = 'disconnected';
alter table channel_accounts drop constraint channel_accounts_status_check;
alter table channel_accounts add constraint channel_accounts_status_check check (status in ('active', 'disabled'));
alter table channel_accounts
  drop column if exists last_error,
  drop column if exists verified_name,
  drop column if exists connected_via,
  drop column if exists access_token_encrypted;

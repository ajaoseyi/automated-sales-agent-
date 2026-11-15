-- Up Migration

-- Extensions are created by infra/server/10-postgres-docker.sh (or -apt.sh) as superuser.
-- These are no-ops when already present, and fail loudly if missing.
create extension if not exists vector;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Request context. Every request / job runs in a transaction that does:
--   set local app.actor       = 'user' | 'system'
--   set local app.user_id     = '<better-auth user id>'   (actor = user)
--   set local app.business_id = '<uuid>'
-- 'system' is used only by the worker and the channel router (server code),
-- never derived from client input. RLS policies call these helpers.
-- ---------------------------------------------------------------------------
create schema app;
grant usage on schema app to app_rw;

create function app.user_id() returns text
  language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '') $$;

create function app.business_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.business_id', true), '')::uuid $$;

create function app.actor() returns text
  language sql stable
  as $$ select coalesce(nullif(current_setting('app.actor', true), ''), 'user') $$;

-- ---------------------------------------------------------------------------
-- Better Auth tables (exact names/columns Better Auth expects).
-- Not business-scoped, so no RLS; only the app role can reach them.
-- ---------------------------------------------------------------------------
create table "user" (
  id text primary key,
  name text not null,
  email text not null unique,
  "emailVerified" boolean not null default false,
  image text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);

create table session (
  id text primary key,
  "expiresAt" timestamptz not null,
  token text not null unique,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "user"(id) on delete cascade
);
create index session_user_idx on session("userId");

create table account (
  id text primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "user"(id) on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope text,
  password text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index account_user_idx on account("userId");

create table verification (
  id text primary key,
  identifier text not null,
  value text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index verification_identifier_idx on verification(identifier);

grant select, insert, update, delete on "user", session, account, verification to app_rw;

-- Down Migration
drop table if exists verification, account, session, "user";
drop schema if exists app cascade;

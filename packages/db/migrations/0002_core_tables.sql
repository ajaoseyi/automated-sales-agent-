-- Up Migration
-- Money is stored as integer KOBO (bigint) everywhere: *_kobo columns.
-- (Paystack works in kobo, so no conversion is needed when it plugs in.)

create type member_role as enum ('owner', 'admin', 'team_member');
create type profile_status as enum ('draft', 'approved', 'superseded');
create type card_source as enum ('form', 'document', 'interview');
create type card_visibility as enum ('public', 'internal');
create type draft_status as enum ('draft', 'approved', 'rejected');
create type rule_source as enum ('default', 'suggested');
create type lead_stage as enum ('new', 'qualified', 'won', 'lost');
create type conversation_status as enum ('agent', 'paused_for_human', 'closed');
create type msg_direction as enum ('inbound', 'outbound');
create type msg_sender as enum ('agent', 'human', 'customer');
create type order_status as enum ('pending_payment', 'paid', 'fulfilled', 'cancelled');
create type scan_status as enum ('pending', 'clean', 'infected', 'skipped');

-- --- business & team --------------------------------------------------------
create table businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text,
  locations text[] not null default '{}',
  hours jsonb not null default '{}',          -- e.g. {"mon":"09:00-18:00",...}
  about text,
  vision text,
  mission text,
  identity jsonb not null default '{}',        -- agent name, greeting, CAC no., socials
  -- Per-business data key for upload encryption, itself encrypted with the
  -- STORAGE_MASTER_KEY env var (AES-256-GCM). Plain key never stored.
  data_key_encrypted bytea,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table memberships (
  business_id uuid not null references businesses(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role member_role not null,
  created_at timestamptz not null default now(),
  primary key (business_id, user_id)
);
create index memberships_user_idx on memberships(user_id);

-- --- catalog & ops -----------------------------------------------------------
create table products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name text not null,
  variant text,
  price_kobo bigint not null check (price_kobo >= 0),
  in_stock boolean not null default true,
  stock_qty integer,
  description text,
  search tsvector generated always as (
    to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(variant,'') || ' ' || coalesce(description,''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index products_business_idx on products(business_id);
create index products_search_idx on products using gin(search);

create table delivery_zones (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  zone text not null,
  fee_kobo bigint not null check (fee_kobo >= 0),
  eta text,
  unique (business_id, zone)
);

-- INTERNAL. Never put in a prompt; reached only through decision tools.
create table business_limits (
  business_id uuid primary key references businesses(id) on delete cascade,
  max_discount_pct numeric(5,2) not null default 0 check (max_discount_pct between 0 and 100),
  approval_threshold_kobo bigint not null default 0,
  refund_window_days integer not null default 0,
  updated_at timestamptz not null default now()
);

-- SENSITIVE. Owner-only writes, audited.
create table bank_details (
  business_id uuid primary key references businesses(id) on delete cascade,
  account_name text not null,
  bank text not null,
  account_number text not null,
  updated_at timestamptz not null default now()
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  storage_path text not null,              -- object key, prefixed with business_id
  original_name text not null,
  type text not null,                      -- pdf | docx | txt | csv | image | whatsapp
  mime_type text not null,
  size_bytes integer not null,
  uploaded_by text references "user"(id) on delete set null,
  scan_status scan_status not null default 'pending',  -- TODO: virus scan
  extracted_at timestamptz,
  extraction_error text,
  created_at timestamptz not null default now()
);
create index documents_business_idx on documents(business_id);

-- --- profile, cards, rules -----------------------------------------------------
create table profile_versions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  version integer not null,
  status profile_status not null default 'draft',
  tone_summary text,
  tone_profile jsonb,                       -- formality, language mix, emoji, greetings, phrases
  faqs jsonb not null default '[]',
  coverage jsonb not null default '{}',     -- situation_key -> {status, reason}
  approved_by text references "user"(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, version)
);
-- At most one approved (live) version per business.
create unique index profile_versions_one_live on profile_versions(business_id) where status = 'approved';

-- Global reference data (not business-scoped).
create table situations (
  key text primary key,
  situation text not null,
  scenario_question text not null,
  capture text not null,
  default_escalate text not null default 'no',  -- 'no' | 'yes' | condition text
  is_supporting boolean not null default false,
  sort_order integer not null default 0
);

create table protocol_cards (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  profile_version_id uuid not null references profile_versions(id) on delete cascade,
  situation_key text references situations(key),
  title text not null,
  owner_words text not null,               -- verbatim source text / interview answer
  rule_summary text not null,
  source card_source not null,
  source_ref text,                         -- document id, interview session id, form section
  evidence text,                           -- short quote shown on the review screen
  visibility card_visibility not null default 'public',
  status draft_status not null default 'draft',
  embedding vector,                        -- dimension fixed per model; see embedding_model
  embedding_model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index protocol_cards_business_idx on protocol_cards(business_id, profile_version_id);

create table escalation_rules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  key text not null,                       -- asks_for_human, angry, refund_damage_complaint, ...
  description text not null,
  trigger_type text not null,              -- 'intent' | 'threshold' | 'tool' | 'coverage'
  enabled boolean not null default true,
  source rule_source not null default 'default',
  status draft_status not null default 'approved',  -- suggested rules start as draft
  escalation_contact text,                 -- SENSITIVE
  created_at timestamptz not null default now(),
  unique (business_id, key)
);

-- --- interview -------------------------------------------------------------------
create table interview_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  profile_version_id uuid references profile_versions(id) on delete set null,
  status text not null default 'active',   -- active | completed | abandoned
  queue text[] not null default '{}',      -- situation keys still to ask
  current_situation text references situations(key),
  followups_used integer not null default 0,
  created_by text references "user"(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table interview_messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  session_id uuid not null references interview_sessions(id) on delete cascade,
  role text not null check (role in ('interviewer', 'owner')),
  situation_key text references situations(key),
  text text not null,
  created_at timestamptz not null default now()
);
create index interview_messages_session_idx on interview_messages(session_id, created_at);

-- --- customers & conversations ---------------------------------------------------
create table customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  channel text not null,                   -- 'sandbox' | 'whatsapp' | ...
  channel_user_id text not null,
  name text,
  lead_stage lead_stage not null default 'new',
  created_at timestamptz not null default now(),
  unique (business_id, channel, channel_user_id)
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  channel text not null,
  status conversation_status not null default 'agent',
  assigned_to text references "user"(id) on delete set null,
  summary text,                            -- 3-line handoff summary
  escalation_reason text,
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index conversations_business_idx on conversations(business_id, status, last_message_at desc);

create table messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  direction msg_direction not null,
  sender msg_sender not null,
  sender_user_id text references "user"(id) on delete set null,  -- for sender = human
  text text,
  media_ref text,
  channel_message_id text,                 -- provider id, for de-duplication
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on messages(conversation_id, created_at);
create unique index messages_dedupe on messages(business_id, channel_message_id) where channel_message_id is not null;

create table orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  items jsonb not null,                    -- [{product_id, name, variant, qty, unit_price_kobo}]
  delivery_zone text,
  delivery_fee_kobo bigint not null default 0,
  total_kobo bigint not null,
  payment_link text,
  status order_status not null default 'pending_payment',
  customer_details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- --- sandbox demo links ---------------------------------------------------------
create table sandbox_links (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  token_hash text not null unique,         -- sha256(token); raw token only in the URL
  label text,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- --- observability ---------------------------------------------------------------
create table usage_events (
  id bigint generated always as identity primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  kind text not null check (kind in ('message', 'model_call')),
  -- message events
  channel text,
  direction msg_direction,
  sender msg_sender,
  conversation_id uuid,
  -- model-call events
  profile text,                            -- 'chat' | 'reasoning' | 'embedding'
  provider text,
  model text,
  used_fallback boolean,
  latency_ms integer,
  input_tokens integer,
  output_tokens integer,
  error text,                              -- e.g. 'rate_limited', 'timeout'
  created_at timestamptz not null default now()
);
create index usage_events_business_idx on usage_events(business_id, created_at desc);

-- Global per-provider daily request counter for the free-tier budget.
-- Contains no business data, so no RLS.
create table llm_daily_usage (
  provider text not null,
  day date not null,
  requests integer not null default 0,
  rate_limited integer not null default 0,
  primary key (provider, day)
);

create table audit_log (
  id bigint generated always as identity primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  actor text,                              -- user id, or 'system'
  action text not null,                    -- INSERT | UPDATE | DELETE
  object text not null,                    -- table name
  object_id text,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_business_idx on audit_log(business_id, created_at desc);

-- Down Migration
drop table if exists audit_log, llm_daily_usage, usage_events, sandbox_links, orders, messages,
  conversations, customers, interview_messages, interview_sessions, escalation_rules,
  protocol_cards, situations, profile_versions, documents, bank_details, business_limits,
  delivery_zones, products, memberships, businesses cascade;
drop type if exists scan_status, order_status, msg_sender, msg_direction, conversation_status,
  lead_stage, rule_source, draft_status, card_visibility, card_source, profile_status, member_role;

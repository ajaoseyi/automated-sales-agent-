-- Up Migration
-- A business's own MCP servers (e.g. its booking or order system), so the agent
-- can look things up live instead of relying only on the static profile.
-- Read-only tools only for now (see docs/milestones/mcp-tools.md).

create table mcp_connections (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name text not null,                          -- shown to the owner, e.g. "Carlot bookings"
  url text not null,                           -- Streamable HTTP endpoint
  -- Bearer token sealed with STORAGE_MASTER_KEY (AES-256-GCM), bound to this
  -- business and connection id. Plain token never stored. Null: no auth.
  auth_token_encrypted bytea,
  status text not null default 'active' check (status in ('active', 'disabled')),
  server_name text,                            -- from the server's initialize reply
  server_instructions text,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, url)
);
create index mcp_connections_business_idx on mcp_connections(business_id);

-- Snapshot of each tool the server listed. A tool is used only when it's
-- read-only, enabled, and its current definition is the one the owner approved
-- (approved_hash = definition_hash). A server that changes a tool's description
-- or schema therefore drops out until the owner reviews it again.
create table mcp_tools (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  connection_id uuid not null references mcp_connections(id) on delete cascade,
  name text not null,
  title text,
  description text not null default '',
  input_schema jsonb not null default '{}',
  read_only boolean not null default false,    -- annotations.readOnlyHint
  definition_hash text not null,
  enabled boolean not null default false,
  approved_hash text,
  updated_at timestamptz not null default now(),
  unique (connection_id, name)
);
create index mcp_tools_business_idx on mcp_tools(business_id);

-- Every tool call the agent makes. Append-only.
create table tool_calls (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  connection_id uuid references mcp_connections(id) on delete set null,
  tool_name text not null,
  arguments jsonb not null default '{}',
  ok boolean not null,
  result_preview text,                         -- first 500 chars, for the owner's review
  duration_ms integer not null,
  created_at timestamptz not null default now()
);
create index tool_calls_conversation_idx on tool_calls(business_id, conversation_id, created_at);

alter table mcp_connections enable row level security;
alter table mcp_tools enable row level security;
alter table tool_calls enable row level security;

create policy mcp_connections_read on mcp_connections for select using (app.can_read(business_id));
create policy mcp_connections_write on mcp_connections for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

create policy mcp_tools_read on mcp_tools for select using (app.can_read(business_id));
create policy mcp_tools_write on mcp_tools for all
  using (app.can_write(business_id, '{owner,admin}', false))
  with check (app.can_write(business_id, '{owner,admin}', false));

create policy tool_calls_read on tool_calls for select using (app.can_read(business_id));
create policy tool_calls_system on tool_calls for insert with check (app.can_write(business_id, '{}', true));

create trigger audit_mcp_connections after insert or update or delete on mcp_connections
  for each row execute function app.audit();
create trigger audit_mcp_tools after insert or update or delete on mcp_tools
  for each row execute function app.audit();

grant select, insert, update, delete on mcp_connections, mcp_tools to app_rw;
grant select, insert on tool_calls to app_rw;

-- Down Migration
drop table if exists tool_calls;
drop table if exists mcp_tools;
drop table if exists mcp_connections;

-- Up Migration
-- The owner's own description of locations and opening hours. `locations` and
-- `hours` are extracted from it on save; this keeps the original wording so the
-- form can show it again and the agent can fall back to it.
alter table businesses add column where_when text;

-- Down Migration
alter table businesses drop column if exists where_when;

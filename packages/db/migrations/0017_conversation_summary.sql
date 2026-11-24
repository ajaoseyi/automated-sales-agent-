-- Up Migration
-- Rolling summary of long chats. conversations.summary (from 0002) holds the
-- text; summary_through_message_id is the newest message it covers (a message
-- id, not a timestamp, so the cursor is exact). The agent sees: summary
-- (everything up to that message) + case facts + the recent messages.
alter table conversations add column summary_through_message_id uuid references messages(id) on delete set null;

-- Down Migration
alter table conversations drop column if exists summary_through_message_id;

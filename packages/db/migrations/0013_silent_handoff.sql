-- Up Migration
-- Silent handoff: the agent stops replying and alerts the sales person, who
-- carries on from the same WhatsApp number (Business app coexistence). The
-- customer sees no "handing over" message.
alter table conversations
  add column paused_at timestamptz,            -- when the agent went quiet (handoff or a teammate replied)
  add column handoff_notified_at timestamptz;  -- when the sales person was alerted

-- Existing paused chats count from their last activity.
update conversations set paused_at = last_message_at where status = 'paused_for_human' and paused_at is null;

-- Down Migration
alter table conversations drop column if exists handoff_notified_at, drop column if exists paused_at;

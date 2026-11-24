-- Up Migration
-- Case facts: the details a sale depends on (delivery address and area, the
-- last quote, short customer preferences), kept per conversation so they stay
-- in the agent's context after the messages they came from leave the history
-- window. Written by code from the sales tools, never free-form by the model.
-- Order status is NOT copied here: it is read live from orders, so "paid" only
-- ever means the business (its system or a teammate) marked the order paid.
alter table conversations add column facts jsonb not null default '{}'::jsonb;

-- Down Migration
alter table conversations drop column if exists facts;

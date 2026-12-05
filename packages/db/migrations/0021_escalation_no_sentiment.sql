-- Up Migration
-- Mood is not a reason to hand a chat over: an upset customer with a simple
-- problem gets the fix from the agent, and one who wants a person says so
-- (asks_for_human). Remove the default "The customer is clearly angry" rule.
-- Owner-written rules (source <> 'default') are left alone.
delete from escalation_rules where key = 'angry_customer' and source = 'default';

-- A discount above the limit goes straight to the owner (no "no" from the
-- agent, no counter-offer first).
update escalation_rules
   set description = 'A discount above the limit'
 where key = 'discount_above_limit' and source = 'default'
   and description = 'A discount above the limit, after one counter-offer';

-- Down Migration
update escalation_rules
   set description = 'A discount above the limit, after one counter-offer'
 where key = 'discount_above_limit' and source = 'default'
   and description = 'A discount above the limit';
insert into escalation_rules (business_id, key, description, trigger_type, source)
select b.id, 'angry_customer', 'The customer is clearly angry', 'intent', 'default'
from businesses b
on conflict (business_id, key) do nothing;

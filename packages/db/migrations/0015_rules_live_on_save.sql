-- Up Migration
-- Rules go live as soon as they're saved: there is no approve/publish step.
-- The agent reads the business's working (draft) profile version directly.
--
-- Owner-written answers are translated into a clear rule by a background job:
--  * rule_from: the owner_words the current rule_summary was written from.
--    NULL, or different from owner_words, means it still needs translating.
--  * rule_note: what the AI found unclear in the owner's answer, shown to the
--    owner beside the rule so they can reword it.
alter table protocol_cards add column rule_from text;
alter table protocol_cards add column rule_note text;

-- Form answers copied from an earlier published version were 'approved', which
-- the system actor can't update under RLS. Approval no longer exists, so put
-- them back to 'draft' and let the translation job reach them.
update protocol_cards set status = 'draft' where status = 'approved' and source = 'form';

-- Down Migration
alter table protocol_cards drop column if exists rule_note;
alter table protocol_cards drop column if exists rule_from;

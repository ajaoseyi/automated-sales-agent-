-- Up Migration
-- Onboarding stepper (M2): completion marker, and one form card per situation
-- per profile version so the Protocols step can upsert answers in place.

alter table businesses add column onboarding_completed_at timestamptz;

create unique index protocol_cards_one_form_answer
  on protocol_cards (profile_version_id, situation_key)
  where source = 'form';

-- At most one draft profile version per business (the one being edited).
create unique index profile_versions_one_draft
  on profile_versions (business_id)
  where status = 'draft';

-- Down Migration
drop index if exists profile_versions_one_draft;
drop index if exists protocol_cards_one_form_answer;
alter table businesses drop column if exists onboarding_completed_at;

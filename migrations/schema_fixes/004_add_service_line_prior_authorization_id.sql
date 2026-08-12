-- Phase 0 corrective migration
-- LLD §3.9.3 p74 — service_line Activity.PriorAuthorizationID

ALTER TABLE service_line
  ADD COLUMN IF NOT EXISTS prior_authorization_id text NULL;

COMMENT ON COLUMN service_line.prior_authorization_id IS
  'LLD §3.9.3 Activity.PriorAuthorizationID — links billed activity to approved prior auth';

-- NOTE: service_line.activity_id (if present) is an IMPLEMENTATION EXTENSION for
-- remittance Activity.ID correlation (Group I). LLD §3.3.3 does not define it;
-- keep it — do not drop.

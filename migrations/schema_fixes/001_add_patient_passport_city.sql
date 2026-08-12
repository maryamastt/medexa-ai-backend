-- Phase 0 corrective migration
-- LLD §3.9.3 p74 — patient Person.Register demographics
-- Safe: ADD COLUMN nullable / encrypted; no data drop.

ALTER TABLE patient
  ADD COLUMN IF NOT EXISTS passport_number_enc bytea NULL,
  ADD COLUMN IF NOT EXISTS city text NULL;

COMMENT ON COLUMN patient.passport_number_enc IS
  'LLD §3.9.3 Person.Register.PassportNumber — envelope-encrypted';
COMMENT ON COLUMN patient.city IS
  'LLD §3.9.3 Person.Register.City';

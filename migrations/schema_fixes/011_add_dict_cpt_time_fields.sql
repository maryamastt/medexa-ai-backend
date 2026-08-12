-- Phase 0 corrective migration
-- LLD §3.3.18 p63 — time-based CPT metadata on dict_cpt (data, not hard-coded)

ALTER TABLE dict_cpt
  ADD COLUMN IF NOT EXISTS time_unit_minutes integer NULL,
  ADD COLUMN IF NOT EXISTS time_minimum_minutes integer NULL;

COMMENT ON COLUMN dict_cpt.time_unit_minutes IS
  'LLD §3.3.18 — minutes per billable unit for time-based codes';
COMMENT ON COLUMN dict_cpt.time_minimum_minutes IS
  'LLD §3.3.18 — minimum measured minutes before first unit (e.g. 13)';

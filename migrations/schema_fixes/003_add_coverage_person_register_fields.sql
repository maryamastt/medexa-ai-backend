-- Phase 0 corrective migration
-- LLD §3.9.3 p74 — coverage Person.Register.Member fields
-- Depends on: 002_create_ref_benefit_package.sql

ALTER TABLE coverage
  ADD COLUMN IF NOT EXISTS contract text NULL,
  ADD COLUMN IF NOT EXISTS package_name text NULL,
  ADD COLUMN IF NOT EXISTS policy_start_date date NULL,
  ADD COLUMN IF NOT EXISTS renewal_date date NULL,
  ADD COLUMN IF NOT EXISTS expiry_date date NULL,
  ADD COLUMN IF NOT EXISTS gross_premium_aed numeric(12,2) NULL,
  ADD COLUMN IF NOT EXISTS policy_holder text NULL,
  ADD COLUMN IF NOT EXISTS company_id text NULL,
  ADD COLUMN IF NOT EXISTS relation text NULL,
  ADD COLUMN IF NOT EXISTS relation_to text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_coverage_package_name'
  ) THEN
    ALTER TABLE coverage
      ADD CONSTRAINT fk_coverage_package_name
      FOREIGN KEY (package_name) REFERENCES ref_benefit_package(code);
  END IF;
END $$;

COMMENT ON COLUMN coverage.contract IS 'LLD §3.9.3 Person.Register.Member.Contract';
COMMENT ON COLUMN coverage.package_name IS 'LLD §3.9.3 PackageName → ref_benefit_package';

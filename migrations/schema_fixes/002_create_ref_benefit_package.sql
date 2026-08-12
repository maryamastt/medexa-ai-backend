-- Phase 0 corrective migration
-- LLD §3.9.4 p74–75 — global Benefit Packages reference (no tenant_id / no RLS)

CREATE TABLE IF NOT EXISTS ref_benefit_package (
  code text PRIMARY KEY,
  description text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE ref_benefit_package IS
  'LLD §3.9.4 Benefit Packages.xls — global reference for coverage.package_name';

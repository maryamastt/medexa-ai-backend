-- Phase 0 corrective migration
-- LLD §3.3.2 p25 — Keys: INDEX(tenant_id, mrn)

CREATE INDEX IF NOT EXISTS idx_patient_tenant_mrn
  ON patient (tenant_id, mrn);

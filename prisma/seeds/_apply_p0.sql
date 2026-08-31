-- Group K / Pre-Auth P0 alignment (WP-173, WP-62, WP-99/105)
BEGIN;
UPDATE prior_auth_policy SET payer = '' WHERE payer IS NULL;
ALTER TABLE prior_auth_policy ALTER COLUMN payer SET DEFAULT '';
ALTER TABLE prior_auth_policy ALTER COLUMN payer SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_prior_auth_policy_payer_service ON prior_auth_policy (payer, service_code) WHERE deleted_at IS NULL;
ALTER TABLE service_order DROP CONSTRAINT IF EXISTS service_order_auth_request_id_fkey;
ALTER TABLE service_order DROP COLUMN IF EXISTS auth_request_id;
ALTER TABLE authorization_request ALTER COLUMN service_order_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS authorization_request_service_order_id_key ON authorization_request (service_order_id);
ALTER TABLE authorization_request ADD COLUMN IF NOT EXISTS necessity_narrative TEXT NOT NULL DEFAULT '';
ALTER TABLE document_requirement ADD COLUMN IF NOT EXISTS kind VARCHAR(32) NOT NULL DEFAULT 'Other';
ALTER TABLE document_requirement ADD COLUMN IF NOT EXISTS required_by JSONB;
ALTER TABLE rule ADD COLUMN IF NOT EXISTS procedure_codes TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE rule ADD COLUMN IF NOT EXISTS encounter_class VARCHAR(32);
ALTER TABLE rule ADD COLUMN IF NOT EXISTS facility_id UUID;
ALTER TABLE rule ALTER COLUMN status SET DEFAULT 'Active';
ALTER TABLE rule ALTER COLUMN source SET DEFAULT 'Medexa';
ALTER TABLE admission_rule ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_release_requires_auth;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_release_requires_auth CHECK (release_state <> 'Released' OR auth_requirement <> 'Required' OR authorization_number IS NOT NULL);
CREATE INDEX IF NOT EXISTS service_order_tenant_visit_idx ON service_order (tenant_id, visit_id);
CREATE INDEX IF NOT EXISTS rule_workflow_step_status_idx ON rule (workflow_step, status);
COMMIT;


// Exact source excerpts from committed migrations; no Prisma-derived DDL.
export const RCM_BASELINE_TABLE_DDL = {
  "recovery_case": "CREATE TABLE \"recovery_case\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"case_id\" UUID,\n    \"reason\" VARCHAR(64) NOT NULL,\n    \"subrogation_target\" VARCHAR(64),\n    \"status\" VARCHAR(64) NOT NULL DEFAULT 'FLAGGED',\n    \"amount_aed\" DECIMAL(12,2) NOT NULL,\n    \"fwa_flag\" BOOLEAN NOT NULL DEFAULT false,\n    \"hical_required\" BOOLEAN NOT NULL DEFAULT false,\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"recovery_case_pkey\" PRIMARY KEY (\"id\")\n);",
  "hical_report": "CREATE TABLE \"hical_report\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"recovery_case_id\" UUID NOT NULL,\n    \"denial_case_id\" UUID,\n    \"report_ref\" TEXT NOT NULL,\n    \"submitted_to\" TEXT NOT NULL DEFAULT 'DHIC',\n    \"law_reference\" TEXT NOT NULL DEFAULT 'Law 11/2013',\n    \"filed_at\" TIMESTAMP(3),\n    \"status\" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"hical_report_pkey\" PRIMARY KEY (\"id\")\n);",
  "complaint_case": "CREATE TABLE \"complaint_case\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"case_id\" UUID,\n    \"category\" VARCHAR(64) NOT NULL,\n    \"detail\" TEXT NOT NULL,\n    \"status\" VARCHAR(64) NOT NULL DEFAULT 'LOGGED',\n    \"intake_source\" VARCHAR(32) NOT NULL DEFAULT 'MANUAL',\n    \"deadline_at\" TIMESTAMP(3),\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"complaint_case_pkey\" PRIMARY KEY (\"id\")\n);",
  "agent_run": "CREATE TABLE \"agent_run\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"case_id\" UUID,\n    \"visit_id\" UUID,\n    \"agent\" VARCHAR(32) NOT NULL,\n    \"mode\" VARCHAR(32) NOT NULL DEFAULT 'Shadow',\n    \"status\" VARCHAR(32) NOT NULL DEFAULT 'Pending',\n    \"started_at\" TIMESTAMP(3),\n    \"completed_at\" TIMESTAMP(3),\n    \"error_message\" TEXT NOT NULL DEFAULT '',\n    \"execution_metadata\" JSONB NOT NULL DEFAULT '{}',\n    \"model_provider\" VARCHAR(64) NOT NULL DEFAULT 'mock',\n    \"input_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"output_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"agent_run_pkey\" PRIMARY KEY (\"id\")\n);",
  "model_invocation_log": "CREATE TABLE \"model_invocation_log\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"agent\" VARCHAR(32) NOT NULL,\n    \"model\" VARCHAR(32) NOT NULL,\n    \"prompt_version\" TEXT NOT NULL,\n    \"input_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"output_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"cached\" BOOLEAN NOT NULL DEFAULT false,\n    \"latency_ms\" INTEGER,\n    \"guardrail_action\" TEXT,\n    \"tokenized\" BOOLEAN NOT NULL DEFAULT true,\n    \"request_ref\" TEXT,\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n\n    CONSTRAINT \"model_invocation_log_pkey\" PRIMARY KEY (\"id\")\n);",
  "ai_invocation": "CREATE TABLE \"ai_invocation\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"agent_run_id\" UUID NOT NULL,\n    \"visit_id\" UUID,\n    \"eligibility_check_id\" UUID,\n    \"task\" VARCHAR(128) NOT NULL,\n    \"provider\" VARCHAR(64) NOT NULL,\n    \"model_identifier\" VARCHAR(255) NOT NULL DEFAULT '',\n    \"prompt_version\" VARCHAR(64) NOT NULL,\n    \"status\" VARCHAR(32) NOT NULL DEFAULT 'STARTED',\n    \"started_at\" TIMESTAMP(3) NOT NULL,\n    \"completed_at\" TIMESTAMP(3),\n    \"latency_ms\" INTEGER NOT NULL DEFAULT 0,\n    \"input_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"output_tokens\" INTEGER NOT NULL DEFAULT 0,\n    \"guardrail_status\" VARCHAR(32) NOT NULL DEFAULT '',\n    \"error_category\" VARCHAR(64) NOT NULL DEFAULT '',\n    \"request_id\" VARCHAR(255) NOT NULL DEFAULT '',\n    \"correlation_id\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"metadata\" JSONB NOT NULL DEFAULT '{}',\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"ai_invocation_pkey\" PRIMARY KEY (\"id\")\n);",
  "provenance": "CREATE TABLE \"provenance\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"resource_type\" TEXT NOT NULL,\n    \"resource_id\" UUID NOT NULL,\n    \"source\" TEXT NOT NULL,\n    \"agent\" TEXT,\n    \"model_invocation_id\" UUID,\n    \"rule_ids\" TEXT[] DEFAULT ARRAY[]::TEXT[],\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n\n    CONSTRAINT \"provenance_pkey\" PRIMARY KEY (\"id\")\n);",
  "documentation_query": "CREATE TABLE \"documentation_query\" (\n    \"id\" UUID NOT NULL,\n    \"tenant_id\" UUID NOT NULL,\n    \"case_id\" UUID NOT NULL,\n    \"reason\" TEXT NOT NULL,\n    \"status\" \"QueryStatus\" NOT NULL DEFAULT 'Open',\n    \"created_at\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,\n    \"updated_at\" TIMESTAMP(3) NOT NULL,\n    \"note_id\" UUID NOT NULL,\n    \"question\" TEXT NOT NULL,\n    \"raised_by\" UUID NOT NULL,\n    \"raised_at\" TIMESTAMP(3) NOT NULL,\n    \"response_note_id\" UUID,\n    \"responded_at\" TIMESTAMP(3),\n    \"closed_at\" TIMESTAMP(3),\n    \"created_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"updated_by\" VARCHAR(128) NOT NULL DEFAULT '',\n    \"deleted_at\" TIMESTAMP(3),\n\n    CONSTRAINT \"documentation_query_pkey\" PRIMARY KEY (\"id\")\n);"
} as const;

export const RCM_EXTRA_COLUMN_DDL = [
  "ALTER TABLE \"appeal\" ADD COLUMN \"tenant_id\" UUID NOT NULL;",
  "ALTER TABLE \"denial_case\" ADD COLUMN \"appeal_draft\" TEXT;",
  "ALTER TABLE \"appeal\" ADD COLUMN \"urgency_score\" DECIMAL(5,2);",
  "ALTER TABLE \"appeal\" ADD COLUMN \"value_score\" DECIMAL(5,2);",
  "ALTER TABLE \"appeal\" ADD COLUMN \"winnability_score\" DECIMAL(5,2);",
  "ALTER TABLE \"appeal\" ADD COLUMN \"priority_score\" DECIMAL(5,2);",
  "ALTER TABLE \"appeal\" ADD COLUMN \"regulatory_citation\" TEXT;",
  "ALTER TABLE \"appeal\" ADD COLUMN \"submitted_at\" TIMESTAMP(3);",
  "ALTER TABLE \"appeal\" ADD COLUMN \"outcome_at\" TIMESTAMP(3);",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"case_id\" UUID;",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"parent_note_id\" UUID;",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"note_kind\" VARCHAR(32) NOT NULL DEFAULT 'CONSULTATION';",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"status\" VARCHAR(32) NOT NULL DEFAULT 'DRAFT';",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"content_hash\" BYTEA;",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"signed_at\" TIMESTAMP(3);",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"signed_by\" UUID;",
  "ALTER TABLE \"consultation_note\" ADD COLUMN \"signer_licence_id\" TEXT;"
] as const;

export const RCM_FOREIGN_KEY_DDL = [
  "ALTER TABLE \"documentation_query\" ADD CONSTRAINT \"documentation_query_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"documentation_query\" ADD CONSTRAINT \"documentation_query_case_id_fkey\" FOREIGN KEY (\"case_id\") REFERENCES \"case\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"documentation_query\" ADD CONSTRAINT \"documentation_query_note_id_fkey\" FOREIGN KEY (\"note_id\") REFERENCES \"consultation_note\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"documentation_query\" ADD CONSTRAINT \"documentation_query_raised_by_fkey\" FOREIGN KEY (\"raised_by\") REFERENCES \"app_user\"(\"id\") ON DELETE RESTRICT ON UPDATE CASCADE;",
  "ALTER TABLE \"documentation_query\" ADD CONSTRAINT \"documentation_query_response_note_id_fkey\" FOREIGN KEY (\"response_note_id\") REFERENCES \"consultation_note\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"provenance\" ADD CONSTRAINT \"provenance_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"provenance\" ADD CONSTRAINT \"provenance_model_invocation_id_fkey\" FOREIGN KEY (\"model_invocation_id\") REFERENCES \"model_invocation_log\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"consultation_note\" ADD CONSTRAINT \"consultation_note_case_id_fkey\" FOREIGN KEY (\"case_id\") REFERENCES \"case\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"consultation_note\" ADD CONSTRAINT \"consultation_note_parent_note_id_fkey\" FOREIGN KEY (\"parent_note_id\") REFERENCES \"consultation_note\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"consultation_note\" ADD CONSTRAINT \"consultation_note_signed_by_fkey\" FOREIGN KEY (\"signed_by\") REFERENCES \"app_user\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"complaint_case\" ADD CONSTRAINT \"complaint_case_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"complaint_case\" ADD CONSTRAINT \"complaint_case_case_id_fkey\" FOREIGN KEY (\"case_id\") REFERENCES \"case\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"recovery_case\" ADD CONSTRAINT \"recovery_case_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"recovery_case\" ADD CONSTRAINT \"recovery_case_case_id_fkey\" FOREIGN KEY (\"case_id\") REFERENCES \"case\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"hical_report\" ADD CONSTRAINT \"hical_report_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"hical_report\" ADD CONSTRAINT \"hical_report_recovery_case_id_fkey\" FOREIGN KEY (\"recovery_case_id\") REFERENCES \"recovery_case\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"hical_report\" ADD CONSTRAINT \"hical_report_denial_case_id_fkey\" FOREIGN KEY (\"denial_case_id\") REFERENCES \"denial_case\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"agent_run\" ADD CONSTRAINT \"agent_run_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"agent_run\" ADD CONSTRAINT \"agent_run_case_id_fkey\" FOREIGN KEY (\"case_id\") REFERENCES \"case\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE;",
  "ALTER TABLE \"agent_run\" ADD CONSTRAINT \"agent_run_visit_id_fkey\" FOREIGN KEY (\"visit_id\") REFERENCES \"visit\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"model_invocation_log\" ADD CONSTRAINT \"model_invocation_log_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"ai_invocation\" ADD CONSTRAINT \"ai_invocation_tenant_id_fkey\" FOREIGN KEY (\"tenant_id\") REFERENCES \"tenant\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"ai_invocation\" ADD CONSTRAINT \"ai_invocation_agent_run_id_fkey\" FOREIGN KEY (\"agent_run_id\") REFERENCES \"agent_run\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"ai_invocation\" ADD CONSTRAINT \"ai_invocation_visit_id_fkey\" FOREIGN KEY (\"visit_id\") REFERENCES \"visit\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;",
  "ALTER TABLE \"ai_invocation\" ADD CONSTRAINT \"ai_invocation_eligibility_check_id_fkey\" FOREIGN KEY (\"eligibility_check_id\") REFERENCES \"eligibility_check\"(\"id\") ON DELETE CASCADE ON UPDATE CASCADE;"
] as const;

export const RCM_INDEX_DDL = [
  "CREATE INDEX \"documentation_query_tenant_id_case_id_status_idx\" ON \"documentation_query\"(\"tenant_id\", \"case_id\", \"status\");",
  "CREATE INDEX \"provenance_tenant_id_resource_type_resource_id_idx\" ON \"provenance\"(\"tenant_id\", \"resource_type\", \"resource_id\");",
  "CREATE INDEX \"provenance_model_invocation_id_idx\" ON \"provenance\"(\"model_invocation_id\");",
  "CREATE INDEX \"appeal_tenant_id_priority_score_idx\" ON \"appeal\"(\"tenant_id\", \"priority_score\");",
  "CREATE INDEX \"complaint_case_tenant_id_status_idx\" ON \"complaint_case\"(\"tenant_id\", \"status\");",
  "CREATE INDEX \"complaint_case_tenant_id_category_idx\" ON \"complaint_case\"(\"tenant_id\", \"category\");",
  "CREATE INDEX \"complaint_case_case_id_idx\" ON \"complaint_case\"(\"case_id\");",
  "CREATE INDEX \"recovery_case_tenant_id_status_idx\" ON \"recovery_case\"(\"tenant_id\", \"status\");",
  "CREATE INDEX \"recovery_case_tenant_id_reason_idx\" ON \"recovery_case\"(\"tenant_id\", \"reason\");",
  "CREATE INDEX \"recovery_case_case_id_idx\" ON \"recovery_case\"(\"case_id\");",
  "CREATE INDEX \"hical_report_tenant_id_recovery_case_id_idx\" ON \"hical_report\"(\"tenant_id\", \"recovery_case_id\");",
  "CREATE INDEX \"hical_report_denial_case_id_idx\" ON \"hical_report\"(\"denial_case_id\");",
  "CREATE UNIQUE INDEX \"hical_report_tenant_id_report_ref_key\" ON \"hical_report\"(\"tenant_id\", \"report_ref\");",
  "CREATE INDEX \"agent_run_tenant_id_agent_status_idx\" ON \"agent_run\"(\"tenant_id\", \"agent\", \"status\");",
  "CREATE INDEX \"model_invocation_log_tenant_id_created_at_idx\" ON \"model_invocation_log\"(\"tenant_id\", \"created_at\");",
  "CREATE INDEX \"model_invocation_log_tenant_id_agent_model_idx\" ON \"model_invocation_log\"(\"tenant_id\", \"agent\", \"model\");",
  "CREATE INDEX \"ai_invocation_tenant_id_task_started_at_idx\" ON \"ai_invocation\"(\"tenant_id\", \"task\", \"started_at\");"
] as const;

export const RCM_GUARD_FUNCTION_DDL = [
  "CREATE OR REPLACE FUNCTION medexa_addendum_submitted_immutable()\nRETURNS trigger AS $$\nBEGIN\n  IF OLD.note_kind = 'ADDENDUM' AND OLD.status = 'SUBMITTED' THEN\n    RAISE EXCEPTION 'addendum consultation_note is immutable after submission';\n  END IF;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;",
  "CREATE OR REPLACE FUNCTION medexa_note_section_addendum_submitted_immutable()\nRETURNS trigger AS $$\nDECLARE\n  parent_kind text;\n  parent_status text;\nBEGIN\n  SELECT note_kind, status INTO parent_kind, parent_status\n  FROM consultation_note\n  WHERE id = COALESCE(NEW.note_id, OLD.note_id);\n\n  IF parent_kind = 'ADDENDUM' AND parent_status = 'SUBMITTED' THEN\n    RAISE EXCEPTION 'note_section is immutable when parent addendum is submitted';\n  END IF;\n\n  IF TG_OP = 'DELETE' THEN\n    RETURN OLD;\n  END IF;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;"
] as const;

export const RCM_GUARD_TRIGGER_DDL = [
  "CREATE TRIGGER trg_addendum_submitted_immutable\n  BEFORE UPDATE ON \"consultation_note\"\n  FOR EACH ROW EXECUTE PROCEDURE medexa_addendum_submitted_immutable();",
  "CREATE TRIGGER trg_note_section_addendum_submitted_update\n  BEFORE UPDATE ON \"note_section\"\n  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();",
  "CREATE TRIGGER trg_note_section_addendum_submitted_delete\n  BEFORE DELETE ON \"note_section\"\n  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();"
] as const;

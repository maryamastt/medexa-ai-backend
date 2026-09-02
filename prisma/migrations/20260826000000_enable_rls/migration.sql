-- Enable RLS for all tenant-scoped tables

ALTER TABLE "coverage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "coverage" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "coverage" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "visit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "visit" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "visit" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "patient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "patient" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "patient" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "encounter" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "encounter" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "encounter" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "documentation_query" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documentation_query" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "documentation_query" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "case" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "case" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "case" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "diagnosis" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "diagnosis" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "diagnosis" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "service_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "service_line" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "service_line" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "activity_observation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "activity_observation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "activity_observation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "supporting_document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supporting_document" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supporting_document" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "audit_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_event" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_event" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "provenance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provenance" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "provenance" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "claim_submission" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "claim_submission" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "claim_submission" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eclaim_payload" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eclaim_payload" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eclaim_payload" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "scrub_finding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scrub_finding" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "scrub_finding" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "resubmission" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resubmission" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "resubmission" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "facility" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "facility" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "facility" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "app_user" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_user" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "app_user" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "user_role" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_role" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "user_role" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "session" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "session" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "login_audit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "login_audit" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "login_audit" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "idempotency_record" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_record" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "idempotency_record" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "async_operation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "async_operation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "async_operation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "payer_playbook" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payer_playbook" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "payer_playbook" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "payer_insight" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payer_insight" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "payer_insight" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "payer_stats" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payer_stats" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "payer_stats" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "scribe_session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scribe_session" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "scribe_session" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "consultation_note" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consultation_note" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "consultation_note" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "note_section" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "note_section" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "note_section" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "service_order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "service_order" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "service_order" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_check" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_check" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_check" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_check_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_check_item" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_check_item" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_benefit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_benefit" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_benefit" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_candidate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_candidate" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_candidate" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_routing_intent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_routing_intent" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_routing_intent" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_bypass" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_bypass" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_bypass" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "eligibility_review" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eligibility_review" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "eligibility_review" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "authorization_request" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authorization_request" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "authorization_request" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "rule_layer_result" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rule_layer_result" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rule_layer_result" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "document_requirement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_requirement" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "document_requirement" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "case_status_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "case_status_history" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "case_status_history" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "supporting_doc" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supporting_doc" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supporting_doc" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "referral" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "referral" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "referral" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "stay" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stay" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stay" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "admission_info" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admission_info" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "admission_info" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "concurrent_review" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "concurrent_review" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "concurrent_review" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "discharge_summary" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "discharge_summary" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "discharge_summary" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "stay_coverage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stay_coverage" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stay_coverage" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "remittance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "remittance" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "remittance" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "remit_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "remit_line" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "remit_line" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "reconciliation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reconciliation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "reconciliation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "variance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "variance" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "variance" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "recon_exception" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recon_exception" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "recon_exception" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "denial_case" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "denial_case" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "denial_case" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "appeal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appeal" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "appeal" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "complaint_case" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "complaint_case" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "complaint_case" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "recovery_case" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recovery_case" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "recovery_case" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "hical_report" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hical_report" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hical_report" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "evidence_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "evidence_item" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "evidence_item" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "appeal_assignment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appeal_assignment" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "appeal_assignment" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "denial_case_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "denial_case_history" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "denial_case_history" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "hical_submission" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hical_submission" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hical_submission" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "agent_run" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_run" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_run" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "model_invocation_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "model_invocation_log" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "model_invocation_log" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "agent_decision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_decision" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_decision" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "ai_invocation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_invocation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ai_invocation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "shadow_comparison" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shadow_comparison" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "shadow_comparison" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "divergence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "divergence" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "divergence" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "divergence_resolution" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "divergence_resolution" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "divergence_resolution" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "graduation_cell" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "graduation_cell" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "graduation_cell" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "learning_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "learning_event" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "learning_event" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "rule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rule" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rule" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "admission_rule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admission_rule" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "admission_rule" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "impact_metric" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "impact_metric" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "impact_metric" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "notification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "notification" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "dashboard_snapshot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dashboard_snapshot" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "dashboard_snapshot" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "document" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "document_access_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_access_log" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "document_access_log" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "rag_embedding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rag_embedding" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "rag_embedding" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "token_vault" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "token_vault" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "token_vault" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "integration_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "integration_connections" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "edch_correlation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edch_correlation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "edch_correlation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "edch_inbound_message" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edch_inbound_message" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "edch_inbound_message" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "canonical_quarantine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "canonical_quarantine" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "canonical_quarantine" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);


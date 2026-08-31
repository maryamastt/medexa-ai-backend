-- Tenant isolation for seven pre-auth tables that carry `tenant_id` but were
-- omitted from 20260826000000_enable_rls.
--
-- Why this matters most for `preauth_review`
-- -----------------------------------------
-- That table is the durable evidence for the human-in-the-loop control: who
-- approved which authorization, when, and with what rationale. Finding C4 moved
-- approval out of a request-body boolean and into this row precisely so that it
-- could not be asserted by a caller. Leaving the row readable and writable across
-- tenants undoes half of that: the fact could not be faked in the request, but it
-- could be read — or inserted — from the wrong tenant by any code path that used
-- the unscoped client. An audit record that is not isolated is not an audit
-- record.
--
-- `document_requirement` and `agent_run` are the other two with live call sites:
-- the first is the missing-documents list the submit gate consults, the second is
-- the per-run trace an operator reads back. `agent_decision`, `ai_invocation`,
-- `edch_correlation` and `outbox_event` have no query sites yet, and that is the
-- cheapest possible moment to protect them — before the first consumer is written
-- against an unscoped assumption.
--
-- Policy shape is copied verbatim from the original migration rather than
-- improved, deliberately: one isolation predicate, expressed one way, across all
-- 77 tables. A second dialect of the same rule is how a subtle asymmetry between
-- tables gets introduced and then goes unnoticed.
--
-- Note on `FOR ALL ... USING` with no `WITH CHECK`: Postgres defaults WITH CHECK
-- to the USING expression, so INSERT and UPDATE of a foreign `tenant_id` are
-- rejected too, not merely hidden. That default is why the original migration is
-- sound, and it is restated here because it is not obvious from reading the SQL.
--
-- Operational consequence, stated plainly: any query against these tables must
-- now run inside the transaction that sets `app.tenant_id`. The four existing
-- call sites are migrated from `prisma.raw` to `prisma.db` in the same change
-- set. A future background publisher over `outbox_event` must open its own
-- tenant scope (see `PreauthActivityWorker.runActivity` for the pattern) or it
-- will fail closed — which is the correct failure, but only if someone knows to
-- expect it.

ALTER TABLE "preauth_review" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "preauth_review" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "preauth_review" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "document_requirement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_requirement" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "document_requirement" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "agent_run" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_run" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_run" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "agent_decision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_decision" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_decision" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "ai_invocation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_invocation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ai_invocation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "edch_correlation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edch_correlation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "edch_correlation" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

ALTER TABLE "outbox_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outbox_event" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "outbox_event" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);

-- PreauthOperation + AuthorizationRequestHistory (IMPROVEMENTS #4, #15)

CREATE TABLE IF NOT EXISTS "preauth_operation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "service_order_id" UUID NOT NULL,
    "command" VARCHAR(64) NOT NULL,
    "phase" VARCHAR(32) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "result_json" JSONB,
    "error_json" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "preauth_operation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "preauth_operation_tenant_id_operation_id_key"
    ON "preauth_operation"("tenant_id", "operation_id");
CREATE INDEX IF NOT EXISTS "preauth_operation_tenant_id_phase_created_at_idx"
    ON "preauth_operation"("tenant_id", "phase", "created_at");

ALTER TABLE "preauth_operation"
    ADD CONSTRAINT "preauth_operation_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "authorization_request_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "authorization_request_id" UUID NOT NULL,
    "service_order_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "actor" VARCHAR(128) NOT NULL DEFAULT '',
    "correlation_id" VARCHAR(64),
    "ruleset_hash" VARCHAR(64),
    "prompt_hash" VARCHAR(64),
    "payload" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "authorization_request_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "authorization_request_history_tenant_id_service_order_id_created_at_idx"
    ON "authorization_request_history"("tenant_id", "service_order_id", "created_at");
CREATE INDEX IF NOT EXISTS "authorization_request_history_authorization_request_id_version_idx"
    ON "authorization_request_history"("authorization_request_id", "version");

ALTER TABLE "authorization_request_history"
    ADD CONSTRAINT "authorization_request_history_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "authorization_request_history"
    ADD CONSTRAINT "authorization_request_history_authorization_request_id_fkey"
    FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "preauth_operation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "preauth_operation" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS preauth_operation_tenant_isolation ON preauth_operation;
CREATE POLICY preauth_operation_tenant_isolation ON preauth_operation
    USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
    WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

ALTER TABLE "authorization_request_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authorization_request_history" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS authorization_request_history_tenant_isolation ON authorization_request_history;
CREATE POLICY authorization_request_history_tenant_isolation ON authorization_request_history
    USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
    WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);

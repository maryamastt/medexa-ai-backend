import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Eligibility migration that creates missing tables and additively upgrades the
 * legacy Django Eligibility tables when they already exist. It never drops or
 * truncates data; only obsolete legacy foreign-key constraints on in-scope tables
 * are removed so those tables can use the existing Node Accounts identities.
 * The down migration is deliberately a no-op for healthcare audit-history safety.
 */
export class EligibilityVisitDomain1787558400000 implements MigrationInterface {
  name = 'EligibilityVisitDomain1787558400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `CREATE TABLE IF NOT EXISTS facility (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        code varchar(128) NOT NULL, name text NOT NULL, active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uniq_facility_tenant_code UNIQUE (tenant_id, code))`,
      `CREATE TABLE IF NOT EXISTS payer (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payer_code text NOT NULL UNIQUE,
        name text NOT NULL, active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS patient (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        emirates_id_enc bytea NOT NULL, emirates_id_hash text NOT NULL, full_name_enc bytea NOT NULL, mrn text NULL,
        date_of_birth date NULL, gender varchar(32) NULL, fhir_patient_id text NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uniq_patient_tenant_emirates_id_hash UNIQUE (tenant_id, emirates_id_hash))`,
      `CREATE TABLE IF NOT EXISTS coverage (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        patient_id uuid NOT NULL REFERENCES patient(id) ON DELETE CASCADE,
        payer_id uuid NOT NULL REFERENCES payer(id) ON DELETE RESTRICT,
        member_id_enc bytea NOT NULL, member_id_hash text NOT NULL, policy_number_enc bytea NULL, plan_name text NULL,
        network_status varchar(32) NOT NULL DEFAULT 'Unknown', effective_from date NULL, effective_to date NULL,
        deductible_aed numeric(12,2) NULL, deductible_remaining_aed numeric(12,2) NULL,
        referral_required boolean NULL, status varchar(32) NOT NULL DEFAULT 'UNKNOWN', fhir_coverage_id text NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uniq_coverage_tenant_payer_member_hash UNIQUE (tenant_id, payer_id, member_id_hash))`,
      `CREATE TABLE IF NOT EXISTS visit (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        patient_id uuid NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        coverage_id uuid NULL REFERENCES coverage(id) ON DELETE SET NULL,
        facility_id text NOT NULL, department text NOT NULL, department_key varchar(128) NOT NULL,
        visit_type varchar(32) NOT NULL, requested_cpt_code varchar(32) NOT NULL DEFAULT '',
        service_description varchar(600) NOT NULL DEFAULT '', benefit_category varchar(128) NOT NULL DEFAULT '',
        service_context_source varchar(32) NOT NULL DEFAULT 'MANUAL', registered_on date NOT NULL,
        checked_in_at timestamptz NOT NULL, checked_in_by uuid NOT NULL,
        eligibility_state varchar(32) NOT NULL DEFAULT 'PENDING', eligibility_reference varchar(128) NULL,
        bypass_reason text NULL, bypass_reconciled_at timestamptz NULL, closed_at timestamptz NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_check (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        visit_id uuid NOT NULL REFERENCES visit(id) ON DELETE CASCADE,
        coverage_id uuid NULL REFERENCES coverage(id) ON DELETE SET NULL, case_id uuid NULL,
        department text NOT NULL, outcome varchar(32) NOT NULL, status varchar(32) NOT NULL,
        verification_method text NOT NULL, network_status varchar(32) NOT NULL DEFAULT 'Unknown',
        effective_from date NULL, effective_to date NULL, deductible_aed numeric(12,2) NULL,
        deductible_remaining_aed numeric(12,2) NULL, referral_required boolean NULL, auth_required boolean NULL,
        uncertain_fields jsonb NOT NULL DEFAULT '[]', confidence_score double precision NOT NULL DEFAULT 0,
        missing_information jsonb NOT NULL DEFAULT '[]', explanation text NOT NULL DEFAULT '',
        payer_stated_reason text NOT NULL DEFAULT '', source varchar(32) NOT NULL DEFAULT 'RULES_ONLY',
        readiness_score int NOT NULL DEFAULT 0 CHECK (readiness_score BETWEEN 0 AND 100),
        score_factors jsonb NOT NULL DEFAULT '[]', recommendation text NOT NULL DEFAULT '',
        retry_metadata jsonb NOT NULL DEFAULT '{}', requested_cpt_code varchar(32) NOT NULL DEFAULT '',
        service_description varchar(600) NOT NULL DEFAULT '', benefit_category varchar(128) NOT NULL DEFAULT '',
        advisory_context jsonb NOT NULL DEFAULT '{}', fhir_request_projection jsonb NOT NULL DEFAULT '{}',
        fhir_projection jsonb NOT NULL DEFAULT '{}', fhir_coverageeligibilityresponse_id text NULL,
        operation_id uuid NULL, idempotency_key varchar(255) NULL, is_current boolean NOT NULL DEFAULT true,
        resolved_by uuid NULL, resolution_note text NOT NULL DEFAULT '', requested_at timestamptz NULL,
        completed_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_check_item (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        eligibility_check_id uuid NOT NULL REFERENCES eligibility_check(id) ON DELETE CASCADE,
        check_type varchar(64) NOT NULL, result varchar(32) NOT NULL, rule_text varchar(255) NOT NULL DEFAULT '',
        evidence jsonb NOT NULL DEFAULT '{}', failure_reason text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uniq_eligibility_check_item_type UNIQUE (eligibility_check_id, check_type))`,
      `CREATE TABLE IF NOT EXISTS eligibility_benefit (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        eligibility_check_id uuid NOT NULL REFERENCES eligibility_check(id) ON DELETE CASCADE,
        category text NOT NULL, covered boolean NOT NULL, copay_aed numeric(12,2) NULL,
        coinsurance_pct numeric(5,2) NULL, limit_aed numeric(12,2) NULL, remaining_aed numeric(12,2) NULL,
        note text NULL, source_reference varchar(255) NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_candidate (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
        eligibility_check_id uuid NOT NULL REFERENCES eligibility_check(id) ON DELETE CASCADE,
        reference varchar(128) NOT NULL, label varchar(255) NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_routing_intent (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, visit_id uuid NOT NULL,
        eligibility_check_id uuid NOT NULL UNIQUE REFERENCES eligibility_check(id) ON DELETE CASCADE,
        route varchar(32) NOT NULL, status varchar(32) NOT NULL, reason text NOT NULL DEFAULT '',
        metadata jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_bypass (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, visit_id uuid NOT NULL,
        bypass_check_id uuid NOT NULL UNIQUE REFERENCES eligibility_check(id) ON DELETE RESTRICT,
        justification text NOT NULL, authorized_by uuid NOT NULL, bypassed_at timestamptz NOT NULL DEFAULT now(),
        reconciled_at timestamptz NULL, reconciliation_check_id uuid NULL REFERENCES eligibility_check(id) ON DELETE SET NULL,
        financial_disposition varchar(32) NOT NULL DEFAULT '', financial_note text NOT NULL DEFAULT '',
        updated_at timestamptz NOT NULL DEFAULT now())`,
      `CREATE TABLE IF NOT EXISTS eligibility_review (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, visit_id uuid NOT NULL,
        eligibility_check_id uuid NOT NULL REFERENCES eligibility_check(id) ON DELETE CASCADE,
        reason text NOT NULL, priority varchar(16) NOT NULL DEFAULT 'NORMAL', status varchar(16) NOT NULL DEFAULT 'OPEN',
        reviewer_id uuid NULL, decision varchar(32) NOT NULL DEFAULT '', explanation text NOT NULL DEFAULT '',
        resolved_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
    ];
    for (const statement of statements) await queryRunner.query(statement);

    const columnExists = async (table: string, column: string): Promise<boolean> => {
      const [row] = await queryRunner.query(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2
         ) AS present`,
        [table, column],
      ) as Array<{ present: boolean }>;
      return row.present;
    };
    const addColumn = async (table: string, column: string, definition: string): Promise<void> => {
      await queryRunner.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
    };

    await addColumn('visit', 'registered_on', 'date NULL');
    await queryRunner.query(`UPDATE visit SET registered_on = checked_in_at::date WHERE registered_on IS NULL`);
    await queryRunner.query(`ALTER TABLE visit ALTER COLUMN registered_on SET NOT NULL`);

    if (await columnExists('eligibility_check', 'resolved_by_id')
        && !(await columnExists('eligibility_check', 'resolved_by'))) {
      await queryRunner.query(`ALTER TABLE eligibility_check RENAME COLUMN resolved_by_id TO resolved_by`);
    }
    await addColumn('eligibility_check', 'resolved_by', 'uuid NULL');
    await addColumn('eligibility_check_item', 'rule_text', `varchar(255) NOT NULL DEFAULT ''`);

    if (await columnExists('eligibility_bypass', 'authorized_by_id')
        && !(await columnExists('eligibility_bypass', 'authorized_by'))) {
      await queryRunner.query(`ALTER TABLE eligibility_bypass RENAME COLUMN authorized_by_id TO authorized_by`);
    }
    await addColumn('eligibility_bypass', 'authorized_by', 'uuid NULL');

    for (const [table, source] of [
      ['eligibility_candidate', 'eligibility_check'],
      ['eligibility_routing_intent', 'eligibility_check'],
    ] as const) {
      await addColumn(table, 'tenant_id', 'uuid NULL');
      await queryRunner.query(
        `UPDATE ${table} target SET tenant_id = source.tenant_id
         FROM ${source} source
         WHERE target.eligibility_check_id = source.id AND target.tenant_id IS NULL`,
      );
      await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN tenant_id SET NOT NULL`);
    }
    await addColumn('eligibility_bypass', 'tenant_id', 'uuid NULL');
    await queryRunner.query(
      `UPDATE eligibility_bypass target SET tenant_id = source.tenant_id
       FROM visit source WHERE target.visit_id = source.id AND target.tenant_id IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE eligibility_bypass ALTER COLUMN tenant_id SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE eligibility_bypass ALTER COLUMN authorized_by SET NOT NULL`);

    const legacyForeignKeys = [
      ['patient', 'patient_tenant_id_7affda04_fk_tenant_id'],
      ['coverage', 'coverage_tenant_id_f89f8d87_fk_tenant_id'],
      ['visit', 'visit_tenant_id_80c73819_fk_tenant_id'],
      ['visit', 'visit_checked_in_by_c2395b72_fk_app_user_id'],
      ['eligibility_check', 'eligibility_check_tenant_id_78db96a6_fk_tenant_id'],
      ['eligibility_check', 'eligibility_check_resolved_by_id_c904043a_fk_app_user_id'],
      ['eligibility_check_item', 'eligibility_check_item_tenant_id_6e12b731_fk_tenant_id'],
      ['eligibility_benefit', 'eligibility_benefit_tenant_id_9782f3c1_fk_tenant_id'],
      ['eligibility_bypass', 'eligibility_bypass_authorized_by_id_c68b5e22_fk_app_user_id'],
    ] as const;
    for (const [table, constraint] of legacyForeignKeys) {
      await queryRunner.query(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint}`);
    }

    const generatedTables = [
      'facility', 'payer', 'patient', 'coverage', 'visit', 'eligibility_check',
      'eligibility_check_item', 'eligibility_benefit', 'eligibility_candidate',
      'eligibility_routing_intent', 'eligibility_bypass', 'eligibility_review',
    ];
    for (const table of generatedTables) {
      if (await columnExists(table, 'id')) {
        await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN id SET DEFAULT gen_random_uuid()`);
      }
      if (await columnExists(table, 'created_at')) {
        await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN created_at SET DEFAULT now()`);
      }
      if (await columnExists(table, 'updated_at')) {
        await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN updated_at SET DEFAULT now()`);
      }
      for (const auditColumn of ['created_by', 'updated_by']) {
        if (await columnExists(table, auditColumn)) {
          await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN ${auditColumn} SET DEFAULT 'node-eligibility'`);
        }
      }
    }

    const legacyDefaults = [
      ['payer', 'type', `'INSURER'`],
      ['patient', 'source', `'NODE_ELIGIBILITY'`],
      ['eligibility_check', 'checked_at', 'now()'],
      ['eligibility_check', 'cited_rule_ids', `'[]'::jsonb`],
      ['eligibility_check', 'deductible_currency', `'AED'`],
      ['eligibility_check', 'dhpo_reference', `''`],
      ['eligibility_check', 'network', `'Unknown'`],
      ['eligibility_check_item', 'rule', `''`],
      ['eligibility_benefit', 'copay_currency', `'AED'`],
      ['eligibility_benefit', 'limit_currency', `'AED'`],
      ['eligibility_benefit', 'remaining_currency', `'AED'`],
    ] as const;
    for (const [table, column, defaultValue] of legacyDefaults) {
      if (await columnExists(table, column)) {
        await queryRunner.query(`ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${defaultValue}`);
      }
    }

    const indexes = [
      `CREATE INDEX IF NOT EXISTS visit_tenant_pat_dept_day
        ON visit (tenant_id, patient_id, department_key, registered_on)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_patient_tenant_emirates_id_hash
        ON patient (tenant_id, emirates_id_hash)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_coverage_tenant_payer_member_hash
        ON coverage (tenant_id, payer_id, member_id_hash)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_eligibility_visit_idempotency
        ON eligibility_check (visit_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_eligibility_current
        ON eligibility_check (tenant_id, visit_id, is_current, created_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_current_eligibility_check_visit
        ON eligibility_check (visit_id) WHERE is_current = true`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_eligibility_check_item_type
        ON eligibility_check_item (eligibility_check_id, check_type)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_open_eligibility_bypass_visit
        ON eligibility_bypass (visit_id) WHERE reconciled_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_eligibility_review_queue
        ON eligibility_review (tenant_id, status, priority)`,
      `CREATE INDEX IF NOT EXISTS idx_visit_eligibility_state
        ON visit (tenant_id, eligibility_state, registered_on)`,
    ];
    for (const index of indexes) await queryRunner.query(index);
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally no-op: Eligibility history is an auditable healthcare record.
  }
}

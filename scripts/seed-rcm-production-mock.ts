/**
 * Seed rcm_production_mock_data.json into the configured DATABASE_URL (Supabase/Postgres).
 *
 * Uses live information_schema columns so schema drift vs prisma/schema.prisma is tolerated
 * (same approach as prisma/seed.ts raw upserts).
 *
 * Run from backend/:
 *   npx ts-node --transpile-only scripts/seed-rcm-production-mock.ts
 *
 * Env:
 *   DATABASE_URL (required)
 *   RCM_MOCK_PATH (optional, default ../rcm_production_mock_data.json)
 *   RCM_MOCK_DRY_RUN=1 (optional — plan only)
 */
import 'dotenv/config';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Pool, type PoolClient } from 'pg';
import {
  DEV_TENANT_UUID,
  isUuid,
  uuidFromSeed,
} from '../src/common/tenancy/tenant-context';

/** Fixture tenant id — invalid RFC UUID version nibble; remapped on seed. */
const LEGACY_FIXTURE_TENANT = '00000000-0000-0000-0000-000000000001';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const fixturePath = resolve(
  process.env.RCM_MOCK_PATH ?? resolve(__dirname, '../../rcm_production_mock_data.json'),
);
const dryRun = process.env.RCM_MOCK_DRY_RUN === '1';

/** Prisma model name → physical table (@@map). */
const MODEL_TABLE: Record<string, string> = {
  Tenant: 'tenant',
  Facility: 'facility',
  Role: 'role',
  AppUser: 'app_user',
  UserRole: 'user_role',
  Notification: 'notification',
  Payer: 'payer',
  Tpa: 'tpa',
  RefBenefitPackage: 'ref_benefit_package',
  RefObservationCode: 'ref_observation_code',
  DictCpt: 'dict_cpt',
  PriorAuthPolicy: 'prior_auth_policy',
  DictIcd10cm: 'dict_icd10cm',
  DenialCode: 'denial_code',
  DrgPricing: 'drg_pricing',
  Rule: 'rule',
  RuleVersion: 'rule_version',
  BrvrRule: 'brvr_rule',
  ResolutionCategory: 'resolution_category',
  Patient: 'patient',
  Coverage: 'coverage',
  Visit: 'visit',
  Encounter: 'encounter',
  ScribeSession: 'scribe_session',
  ConsultationNote: 'consultation_note',
  NoteSection: 'note_section',
  ServiceOrder: 'service_order',
  Case: 'case',
  Diagnosis: 'diagnosis',
  ServiceLine: 'service_line',
  SupportingDocument: 'supporting_document',
  DocumentationQuery: 'documentation_query',
  EligibilityCheck: 'eligibility_check',
  EligibilityCheckItem: 'eligibility_check_item',
  EligibilityBenefit: 'eligibility_benefit',
  EligibilityBypass: 'eligibility_bypass',
  EligibilityReview: 'eligibility_review',
  AuthorizationRequest: 'authorization_request',
  PreauthReview: 'preauth_review',
  DocumentRequirement: 'document_requirement',
  RuleLayerResult: 'rule_layer_result',
  ClaimSubmission: 'claim_submission',
  EclaimPayload: 'eclaim_payload',
  ScrubFinding: 'scrub_finding',
  Resubmission: 'resubmission',
  Remittance: 'remittance',
  RemitLine: 'remit_line',
  AgentDecision: 'agent_decision',
  Reconciliation: 'reconciliation',
  DenialCase: 'denial_case',
  EvidenceItem: 'evidence_item',
  AppealAssignment: 'appeal_assignment',
  DenialCaseHistory: 'denial_case_history',
  Appeal: 'appeal',
  Variance: 'variance',
  ReconException: 'recon_exception',
  Stay: 'stay',
  StayCoverage: 'stay_coverage',
  AdmissionInfo: 'admission_info',
  ConcurrentReview: 'concurrent_review',
  DischargeSummary: 'discharge_summary',
  ShadowComparison: 'shadow_comparison',
  Divergence: 'divergence',
  DivergenceResolution: 'divergence_resolution',
  GraduationCell: 'graduation_cell',
  RecoveryCase: 'recovery_case',
  HicalReport: 'hical_report',
  HicalSubmission: 'hical_submission',
  ComplaintCase: 'complaint_case',
  CaseStatusHistory: 'case_status_history',
  AuditEvent: 'audit_event',
  RcmPipelineHandoff: 'rcm_pipeline_handoff',
};

/** Insert order — parents before children. */
const INSERT_ORDER: string[] = [
  'Tenant',
  'Facility',
  'Role',
  'AppUser',
  'UserRole',
  'Notification',
  'Payer',
  'Tpa',
  'RefBenefitPackage',
  'RefObservationCode',
  'DictCpt',
  'PriorAuthPolicy',
  'DictIcd10cm',
  'DenialCode',
  'DrgPricing',
  'Rule',
  'RuleVersion',
  'BrvrRule',
  'ResolutionCategory',
  'Patient',
  'Coverage',
  'Visit',
  'Encounter',
  'ScribeSession',
  'ConsultationNote',
  'NoteSection',
  'ServiceOrder',
  'Case',
  'Diagnosis',
  'ServiceLine',
  'SupportingDocument',
  'DocumentationQuery',
  'EligibilityCheck',
  'EligibilityCheckItem',
  'EligibilityBenefit',
  'EligibilityBypass',
  'EligibilityReview',
  'AuthorizationRequest',
  'PreauthReview',
  'DocumentRequirement',
  'RuleLayerResult',
  'ClaimSubmission',
  'EclaimPayload',
  'ScrubFinding',
  'Resubmission',
  'Remittance',
  'RemitLine',
  'AgentDecision',
  'Reconciliation',
  'DenialCase',
  'EvidenceItem',
  'AppealAssignment',
  'DenialCaseHistory',
  'Appeal',
  'Variance',
  'ReconException',
  'Stay',
  'StayCoverage',
  'AdmissionInfo',
  'ConcurrentReview',
  'DischargeSummary',
  'ShadowComparison',
  'Divergence',
  'DivergenceResolution',
  'GraduationCell',
  'RecoveryCase',
  'HicalReport',
  'HicalSubmission',
  'ComplaintCase',
  'CaseStatusHistory',
  'AuditEvent',
  'RcmPipelineHandoff',
];

type ColMeta = { name: string; udt: string; isNullable: boolean; hasDefault: boolean };

/** Explicit Prisma-field → DB-column when camelToSnake is wrong. */
const FIELD_ALIASES: Record<string, string> = {
  // DenialCode
  family: 'root_cause_family',
  evidenceCategory: 'evidence_category',
  fwaFlag: 'fwa_flag',
  // Brvr
  eclVrId: 'ecl_vr_id',
  // common
  payerCode: 'payer_code',
  // ServiceOrder — old fixture used shortened key
  authRequestId: 'authorization_request_id',
  // NoteSection
  authoredById: 'authored_by',
  // ScribeSession
  clinicianId: 'clinician_id',
};

function camelToSnake(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

function resolveColumn(key: string, colByName: Map<string, ColMeta>): string | null {
  if (FIELD_ALIASES[key] && colByName.has(FIELD_ALIASES[key])) {
    return FIELD_ALIASES[key];
  }
  const snake = camelToSnake(key);
  if (colByName.has(snake)) return snake;
  // Prisma XxxId often maps to xxx (e.g. checkedInById → checked_in_by)
  if (key.endsWith('Id') && key.length > 2) {
    const alt = camelToSnake(key.slice(0, -2));
    if (colByName.has(alt)) return alt;
  }
  return null;
}

function looksLikeUuid(v: unknown): boolean {
  return (
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  );
}

function coerceValue(udt: string, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (udt === 'bytea') {
    if (typeof value === 'string') return Buffer.from(value, 'utf8');
    if (Buffer.isBuffer(value)) return value;
    return Buffer.from(String(value), 'utf8');
  }
  if (udt === 'jsonb' || udt === 'json') {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (udt === 'bool') return Boolean(value);
  if (udt === 'uuid') return String(value);
  if (udt === 'numeric' || udt === 'float8' || udt === 'float4' || udt === 'int4' || udt === 'int8') {
    if (typeof value === 'string' && value.trim() === '') return null;
    return value;
  }
  if (udt === 'timestamp' || udt === 'timestamptz' || udt === 'date') {
    if (typeof value === 'string' && value.trim() === '') return null;
    if (udt === 'date' && typeof value === 'string' && value.includes('T')) {
      return value.slice(0, 10);
    }
    return value;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function rewriteIds(rows: Record<string, unknown>[], remap: Map<string, string>): void {
  if (!remap.size) return;
  for (let i = 0; i < rows.length; i += 1) {
    rows[i] = deepRewriteRemap(rows[i], remap) as Record<string, unknown>;
  }
}

function deepRewriteRemap(value: unknown, remap: Map<string, string>): unknown {
  if (typeof value === 'string') {
    return remap.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepRewriteRemap(item, remap));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = deepRewriteRemap(nested, remap);
    }
    return out;
  }
  return value;
}

/** Nest isUuid() rejects fixture ids like 14700000-0000-0000-0000-000000000019 (version 0000). */
function normalizeFixtureUuids(byModel: Map<string, Record<string, unknown>[]>): Map<string, string> {
  const remap = new Map<string, string>();

  const visit = (value: unknown): void => {
    if (typeof value === 'string' && looksLikeUuid(value)) {
      if (value === LEGACY_FIXTURE_TENANT) {
        remap.set(value, DEV_TENANT_UUID);
      } else if (!isUuid(value) && !remap.has(value)) {
        remap.set(value, uuidFromSeed(`rcm-mock:${value}`));
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value && typeof value === 'object') {
      Object.values(value as Record<string, unknown>).forEach(visit);
    }
  };

  for (const rows of byModel.values()) {
    rows.forEach(visit);
  }

  if (!remap.size) return remap;

  for (const rows of byModel.values()) {
    rewriteIds(rows, remap);
  }

  console.log(
    `Normalized ${remap.size} fixture UUID(s) to RFC form (tenant → ${DEV_TENANT_UUID})`,
  );

  if (process.env.RCM_MOCK_DRY_RUN !== '1') {
    const sample = remap.get('14700000-0000-0000-0000-000000000019');
    if (sample && !isUuid(sample)) {
      throw new Error(`rcm-mock UUID normalize self-check failed for variance id → ${sample}`);
    }
  }
  return remap;
}

/** Drop rows keyed by pre-normalize fixture ids so re-seed does not duplicate. */
async function purgeSupersededFixtureIds(
  client: PoolClient,
  remap: Map<string, string>,
): Promise<void> {
  const oldIds = [...remap.keys()];
  if (!oldIds.length) return;
  const tables = [...INSERT_ORDER].reverse();
  let total = 0;
  for (const model of tables) {
    const table = MODEL_TABLE[model];
    if (!table) continue;
    try {
      const result = await client.query(
        `DELETE FROM "${table}" WHERE id::text = ANY($1::text[])`,
        [oldIds],
      );
      if (result.rowCount) {
        total += result.rowCount;
        console.log(`Purged ${result.rowCount} superseded ${table} row(s)`);
      }
    } catch {
      /* table may not exist or lack id */
    }
  }
  if (total) console.log(`Purged ${total} superseded fixture row(s) total`);
}

async function remapExistingUniques(
  client: PoolClient,
  byModel: Map<string, Record<string, unknown>[]>,
): Promise<Map<string, string>> {
  const remap = new Map<string, string>();

  for (const p of byModel.get('Payer') ?? []) {
    const code = String(p.payerCode ?? p.code ?? '');
    const id = String(p.id ?? '');
    if (!code || !id) continue;
    const found = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM payer WHERE payer_code = $1 LIMIT 1`,
      [code],
    );
    if (found.rows[0] && found.rows[0].id !== id && isUuid(found.rows[0].id)) {
      console.log(`Remap payer ${code}: ${id} → ${found.rows[0].id}`);
      remap.set(id, found.rows[0].id);
      p.id = found.rows[0].id;
    }
  }

  for (const row of byModel.get('ResolutionCategory') ?? []) {
    const key = String(row.key ?? '');
    const id = String(row.id ?? '');
    if (!key || !id) continue;
    const found = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM resolution_category WHERE key = $1 LIMIT 1`,
      [key],
    );
    if (found.rows[0] && found.rows[0].id !== id && isUuid(found.rows[0].id)) {
      console.log(`Remap resolution_category ${key}: ${id} → ${found.rows[0].id}`);
      remap.set(id, found.rows[0].id);
      row.id = found.rows[0].id;
    }
  }

  for (const row of byModel.get('BrvrRule') ?? []) {
    const ecl = String(row.eclVrId ?? row.ecl_vr_id ?? '');
    const id = String(row.id ?? '');
    if (!ecl || !id) continue;
    const found = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM brvr_rule WHERE ecl_vr_id = $1 LIMIT 1`,
      [ecl],
    );
    if (found.rows[0] && found.rows[0].id !== id && isUuid(found.rows[0].id)) {
      console.log(`Remap brvr_rule ${ecl}: ${id} → ${found.rows[0].id}`);
      remap.set(id, found.rows[0].id);
      row.id = found.rows[0].id;
    }
  }

  for (const rows of byModel.values()) {
    rewriteIds(rows, remap);
  }
  return remap;
}

async function loadColumns(client: PoolClient): Promise<Map<string, ColMeta[]>> {
  const r = await client.query<{
    table_name: string;
    column_name: string;
    udt_name: string;
    is_nullable: string;
    column_default: string | null;
  }>(
    `SELECT table_name, column_name, udt_name, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`,
  );
  const map = new Map<string, ColMeta[]>();
  for (const row of r.rows) {
    const list = map.get(row.table_name) ?? [];
    list.push({
      name: row.column_name,
      udt: row.udt_name,
      isNullable: row.is_nullable === 'YES',
      hasDefault: row.column_default !== null,
    });
    map.set(row.table_name, list);
  }
  return map;
}

function collectRows(
  fixture: {
    shared_records?: Record<string, Record<string, unknown>[]>;
    scenarios?: { records?: Record<string, Record<string, unknown>[]>; scenario_id?: string }[];
  },
): Map<string, Record<string, unknown>[]> {
  const byModel = new Map<string, Record<string, unknown>[]>();
  const add = (model: string, rows: Record<string, unknown>[] | undefined) => {
    if (!rows?.length) return;
    const bucket = byModel.get(model) ?? [];
    bucket.push(...rows);
    byModel.set(model, bucket);
  };
  for (const [model, rows] of Object.entries(fixture.shared_records ?? {})) {
    add(model, rows);
  }
  for (const scenario of fixture.scenarios ?? []) {
    for (const [model, rows] of Object.entries(scenario.records ?? {})) {
      add(model, rows);
    }
  }
  // Dedupe by id when present
  for (const [model, rows] of byModel) {
    const seen = new Set<string>();
    const deduped: Record<string, unknown>[] = [];
    for (const row of rows) {
      const id = row.id != null ? String(row.id) : null;
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      deduped.push(row);
    }
    byModel.set(model, deduped);
  }
  return byModel;
}

async function upsertRow(
  client: PoolClient,
  table: string,
  cols: ColMeta[],
  row: Record<string, unknown>,
): Promise<'ok' | 'skip'> {
  const colByName = new Map(cols.map((c) => [c.name, c]));
  const snakeEntries: { col: string; val: unknown; udt: string }[] = [];

  for (const [key, raw] of Object.entries(row)) {
    if (key.startsWith('_')) continue;
    const col = resolveColumn(key, colByName);
    if (!col) continue;
    if (raw === undefined) continue;
    if (snakeEntries.some((e) => e.col === col)) continue;
    snakeEntries.push({ col, val: coerceValue(colByName.get(col)!.udt, raw), udt: colByName.get(col)!.udt });
  }

  const now = new Date().toISOString();
  const ensure = (col: string, val: unknown) => {
    if (!colByName.has(col)) return;
    if (snakeEntries.some((e) => e.col === col)) return;
    snakeEntries.push({ col, val, udt: colByName.get(col)!.udt });
  };
  ensure('created_at', now);
  ensure('updated_at', now);
  ensure('created_by', 'rcm-mock-seed');
  ensure('updated_by', 'rcm-mock-seed');
  ensure('assigned_at', now);
  ensure('published_at', now);
  ensure('near_breach', false);
  ensure('shadow_mode', false);
  ensure('imported_at', now);
  ensure('received_at', now);
  ensure('fwa_flag', false);
  ensure('is_time_based', false);
  ensure('is_current', true);
  ensure('uncertain_fields', []);
  ensure('missing_information', []);
  ensure('score_factors', []);
  ensure('retry_metadata', {});
  ensure('advisory_context', {});
  ensure('fhir_projection', {});
  ensure('fhir_request_projection', {});
  if (table === 'case') {
    ensure('readiness_score', 0);
    ensure('sla_minutes_remaining', 0);
    ensure('service_summary', 'RCM mock case');
    ensure('workflow_step', 'CASE_ASSEMBLY');
    ensure('risk_level', 'Low');
    ensure('agent_decision', 'ASSEMBLE');
    ensure('agent_explanation', 'Seeded from rcm_production_mock_data.json');
    ensure('review_status', 'PENDING');
    ensure('decision_status', 'PENDING');
    ensure('billing_status', 'NOT_BILLED');
    ensure('payment_status', 'NOT_DUE');
  }

  /*
    Fill remaining NOT NULL columns that have no database default.

    ── Why `hasDefault` is checked ──────────────────────────────────────────
    This loop used to fill *every* NOT NULL column the fixture omitted, writing
    '' into any varchar. For a status column that is wrong in a way nothing
    catches: `authorization_request.review_status` is NOT NULL VARCHAR(32)
    DEFAULT 'Pending', so an omitted value should become 'Pending' — instead the
    row was seeded with an empty string, which is not a member of any status
    vocabulary and which no branch in the application handles. The row looks
    populated and matches no filter.

    Skipping columns that carry a default lets Postgres apply the value the
    schema already declares, which is both correct and the only way a seeded row
    satisfies the LLD §3.5 CHECK constraints on the pre-auth status axes.
  */
  for (const meta of cols) {
    if (meta.isNullable) continue;
    if (meta.hasDefault) continue;
    if (snakeEntries.some((e) => e.col === meta.name)) continue;
    if (meta.name === 'id') continue;
    let val: unknown = null;
    if (meta.udt === 'jsonb' || meta.udt === 'json') {
      val =
        /fields|factors|information|items|array|list/i.test(meta.name) || meta.name.endsWith('s')
          ? []
          : {};
    } else if (meta.udt === 'bool') val = false;
    else if (meta.udt === 'int4' || meta.udt === 'int8' || meta.udt === 'float8' || meta.udt === 'numeric')
      val = 0;
    else if (meta.udt === 'text' || meta.udt === 'varchar') val = '';
    else if (meta.udt === 'timestamptz' || meta.udt === 'timestamp') val = now;
    else if (meta.udt === 'date') val = now.slice(0, 10);
    else if (meta.udt === 'uuid') {
      const rowId = row.id != null ? String(row.id) : `${table}-${meta.name}`;
      val = uuidFromSeed(`rcm-mock:${table}.${meta.name}:${rowId}`);
    } else continue;
    snakeEntries.push({ col: meta.name, val, udt: meta.udt });
  }

  // Drop nulls for non-nullable columns (except we still need id)
  const filtered = snakeEntries.filter((e) => {
    if (e.val !== null && e.val !== undefined) return true;
    const meta = colByName.get(e.col);
    return Boolean(meta?.isNullable);
  });

  if (!filtered.length) return 'skip';

  const hasId = filtered.some((e) => e.col === 'id');
  const names = filtered.map((e) => `"${e.col}"`);
  const values = filtered.map((e) => {
    if (e.udt === 'jsonb' || e.udt === 'json') {
      return typeof e.val === 'string' ? e.val : JSON.stringify(e.val ?? null);
    }
    return e.val;
  });

  const castPlaceholders = filtered.map((e, i) => {
    const p = `$${i + 1}`;
    if (e.udt === 'jsonb') return `${p}::jsonb`;
    if (e.udt === 'json') return `${p}::json`;
    if (e.udt === 'uuid' && looksLikeUuid(e.val)) return `${p}::uuid`;
    if (e.udt === 'bytea') return `${p}::bytea`;
    if (e.udt === 'numeric') return `${p}::numeric`;
    return p;
  });

  let sql: string;
  if (hasId) {
    const updates = filtered
      .filter((e) => e.col !== 'id')
      .map((e) => {
        const idx = filtered.findIndex((x) => x.col === e.col) + 1;
        let rhs = `$${idx}`;
        if (e.udt === 'jsonb') rhs += '::jsonb';
        else if (e.udt === 'json') rhs += '::json';
        else if (e.udt === 'uuid') rhs += '::uuid';
        else if (e.udt === 'bytea') rhs += '::bytea';
        else if (e.udt === 'numeric') rhs += '::numeric';
        return `"${e.col}" = ${rhs}`;
      });
    if (table === 'audit_event') {
      sql = `INSERT INTO "${table}" (${names.join(', ')})
             VALUES (${castPlaceholders.join(', ')})
             ON CONFLICT (id) DO NOTHING`;
    } else {
      sql = `INSERT INTO "${table}" (${names.join(', ')})
             VALUES (${castPlaceholders.join(', ')})
             ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`;
    }
  } else if (table === 'denial_code' && filtered.some((e) => e.col === 'code')) {
    const updates = filtered
      .filter((e) => e.col !== 'code')
      .map((e) => {
        const idx = filtered.findIndex((x) => x.col === e.col) + 1;
        return `"${e.col}" = $${idx}`;
      });
    sql = `INSERT INTO "${table}" (${names.join(', ')})
           VALUES (${castPlaceholders.join(', ')})
           ON CONFLICT (code) DO UPDATE SET ${updates.join(', ')}`;
  } else if (table === 'resolution_category' && filtered.some((e) => e.col === 'key')) {
    const updates = filtered
      .filter((e) => e.col !== 'key')
      .map((e) => {
        const idx = filtered.findIndex((x) => x.col === e.col) + 1;
        return `"${e.col}" = $${idx}`;
      });
    sql = `INSERT INTO "${table}" (${names.join(', ')})
           VALUES (${castPlaceholders.join(', ')})
           ON CONFLICT (key) DO UPDATE SET ${updates.join(', ')}`;
  } else if (table === 'brvr_rule' && filtered.some((e) => e.col === 'ecl_vr_id')) {
    const updates = filtered
      .filter((e) => e.col !== 'ecl_vr_id')
      .map((e) => {
        const idx = filtered.findIndex((x) => x.col === e.col) + 1;
        return `"${e.col}" = $${idx}`;
      });
    sql = `INSERT INTO "${table}" (${names.join(', ')})
           VALUES (${castPlaceholders.join(', ')})
           ON CONFLICT (ecl_vr_id) DO UPDATE SET ${updates.join(', ')}`;
  } else {
    sql = `INSERT INTO "${table}" (${names.join(', ')})
           VALUES (${castPlaceholders.join(', ')})
           ON CONFLICT DO NOTHING`;
  }

  await client.query(sql, values);
  return 'ok';
}

async function main() {
  console.log(`Fixture: ${fixturePath}`);
  console.log(`Dry run: ${dryRun}`);
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const byModel = collectRows(fixture);
  const uuidRemap = normalizeFixtureUuids(byModel);

  const useSsl =
    !databaseUrl.includes('localhost') &&
    !databaseUrl.includes('127.0.0.1') &&
    !databaseUrl.includes('sslmode=disable');

  const pool = new Pool({
    connectionString: databaseUrl,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    max: 1,
  });
  const client = await pool.connect();
  await client.query(`SET app.tenant_id = '${DEV_TENANT_UUID}'`);

  const stats: Record<string, { ok: number; err: number; skip: number }> = {};
  const errors: { model: string; id?: string; message: string }[] = [];

  try {
    const columns = await loadColumns(client);
    console.log(`Live public tables: ${columns.size}`);

    await remapExistingUniques(client, byModel);

    if (!dryRun && uuidRemap.size) {
      await purgeSupersededFixtureIds(client, uuidRemap);
    }

    if (!dryRun) {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.tenant_id = '${DEV_TENANT_UUID}'`);
    }

    for (const model of INSERT_ORDER) {
      const rows = byModel.get(model);
      if (!rows?.length) continue;
      const table = MODEL_TABLE[model];
      if (!table) {
        console.warn(`No table map for model ${model}`);
        continue;
      }
      const cols = columns.get(table);
      if (!cols) {
        console.warn(`Table missing in DB: ${table} (model ${model}) — skipping ${rows.length} rows`);
        stats[model] = { ok: 0, err: 0, skip: rows.length };
        continue;
      }

      stats[model] = stats[model] ?? { ok: 0, err: 0, skip: 0 };
      if (dryRun) {
        console.log(`[dry] ${model} → ${table}: ${rows.length} rows (${cols.length} live cols)`);
        stats[model].skip = rows.length;
        continue;
      }

      for (const row of rows) {
        const sp = `sp_${model.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20)}_${stats[model].ok + stats[model].err}`;
        try {
          await client.query(`SAVEPOINT ${sp}`);
          const rowTenant = (row.tenantId ?? row.tenant_id ?? DEV_TENANT_UUID) as string;
          if (rowTenant && isUuid(rowTenant)) {
            await client.query(`SET LOCAL app.tenant_id = '${rowTenant}'`);
          }
          const result = await upsertRow(client, table, cols, row);
          await client.query(`RELEASE SAVEPOINT ${sp}`);
          if (result === 'ok') stats[model].ok += 1;
          else stats[model].skip += 1;
        } catch (e) {
          try {
            await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          } catch {
            /* ignore */
          }
          stats[model].err += 1;
          const message = e instanceof Error ? e.message : String(e);
          errors.push({ model, id: row.id != null ? String(row.id) : undefined, message });
          if (errors.length <= 25) {
            console.error(`ERR ${model} ${row.id ?? '?'}: ${message}`);
          }
        }
      }
      console.log(
        `${model}: ok=${stats[model].ok} err=${stats[model].err} skip=${stats[model].skip}`,
      );
    }

    // Models in fixture not in INSERT_ORDER
    for (const model of byModel.keys()) {
      if (!INSERT_ORDER.includes(model) && !MODEL_TABLE[model]) {
        console.warn(`Unmapped fixture model (skipped): ${model} (${byModel.get(model)!.length})`);
      } else if (!INSERT_ORDER.includes(model) && MODEL_TABLE[model]) {
        console.warn(`Mapped but not in INSERT_ORDER (skipped): ${model}`);
      }
    }

    if (dryRun) {
      console.log('Dry run complete — no writes.');
    } else {
      try {
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      } catch {
        /* some DBs disallow */
      }
      try {
        await client.query('COMMIT');
        console.log(`Commit OK (${errors.length} row errors isolated via savepoints).`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error(`COMMIT failed: ${message} — rolling back.`);
        await client.query('ROLLBACK');
        process.exitCode = 1;
        return;
      }
      if (errors.length) process.exitCode = 1;
    }
  } catch (e) {
    if (!dryRun) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore */
      }
    }
    throw e;
  } finally {
    client.release();
    await pool.end();
  }

  console.log('\nSummary');
  let totalOk = 0;
  let totalErr = 0;
  for (const [m, s] of Object.entries(stats)) {
    totalOk += s.ok;
    totalErr += s.err;
    if (s.ok || s.err) console.log(`  ${m}: ${s.ok} ok / ${s.err} err`);
  }
  console.log(`Totals: ${totalOk} upserted, ${totalErr} errors`);
  if (errors.length) {
    console.log('\nFirst errors:');
    for (const e of errors.slice(0, 15)) {
      console.log(`  [${e.model}] ${e.id ?? '-'}: ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

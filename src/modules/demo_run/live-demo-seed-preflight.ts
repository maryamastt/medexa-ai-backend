import { Prisma } from '@prisma/client';
import { hashValue } from '../patients/utils/emirates-id.util';
import {
  DEMO_BRVR_IDS,
  DEMO_CPT,
  DEMO_ICD,
  DEMO_OPERATOR_SUB,
  DEMO_ROLE_KEY,
  DEMO_SCOPES,
  LIVE_DEMO_REQUIRED_DATA_ITEMS,
  type LiveDemoDataInspection,
} from './live-demo-data.bootstrap';
import {
  DEMO_RUN_APP_USER_ID,
  DEMO_RUN_CHECKIN_USER_ID,
  DEMO_RUN_CHECKIN_USER_SUB,
  DEMO_RUN_ELIGIBILITY_ROLE_ID,
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_PAYER_CODE,
  DEMO_RUN_TENANT_ID,
} from './demo-run.constants';
import { stableDemoUuid } from './demo-rule-definitions';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from './demo-rule-definitions';
import { DEMO_PATIENT_PROFILES } from './profiles/demo-patient-profiles';

export type LiveDemoSeedRow = {
  kind: string;
  data: Record<string, unknown>;
};

const REQUIRED_TABLES = [
  'tenant', 'facility', 'role', 'app_user', 'user_role', 'payer', 'dict_cpt',
  'dict_icd10cm', 'prior_auth_policy', 'brvr_rule', 'patient', 'coverage',
] as const;

const BRVR = [
  { id: 'ECL-VR-017', object: 'Diagnosis', element: 'Type', rule: 'A claim must have exactly one Principal Diagnosis.' },
  { id: 'ECL-VR-014', object: 'Claim', element: 'Gross', rule: 'Gross amount must be greater than or equal to PatientShare + Net.' },
  { id: 'ECL-VR-043', object: 'Activity', element: 'Clinician', rule: 'Clinician ID must be a valid DHA license format.' },
] as const;

// to_jsonb(record) omits physically absent columns. Absence is unavailable
// evidence, not a verified difference in an existing business-row value.
const INSPECTED_FIELDS: Record<string, readonly string[]> = {
  tenant: ['id', 'name', 'slug', 'status', 'region', 'facility_license', 'deleted_at'],
  facility: ['id', 'tenant_id', 'code', 'name', 'active'],
  role: ['id', 'key', 'name', 'description', 'is_system', 'scopes'],
  app_user: ['id', 'tenant_id', 'cognito_sub', 'email', 'display_name', 'status', 'mfa_enabled', 'deleted_at'],
  user_role: ['id', 'tenant_id', 'user_id', 'role_id'],
  payer: ['id', 'payer_code', 'name', 'license', 'type', 'active', 'deleted_at'],
  dict_cpt: ['code', 'description', 'active'],
  dict_icd10cm: ['code', 'description', 'active'],
  prior_auth_policy: ['payer', 'service_code', 'service_label', 'requirement', 'required_docs', 'policy_ref', 'status', 'deleted_at'],
  brvr_rule: ['id', 'ecl_vr_id', 'object', 'element', 'rule', 'transactions', 'local'],
  patient: ['id', 'tenant_id', 'emirates_id_hash', 'mrn', 'date_of_birth', 'gender', 'nationality', 'source', 'deleted_at'],
  coverage: ['id', 'tenant_id', 'payer_id', 'patient_id', 'member_id_hash', 'plan_name', 'network_status', 'status', 'effective_from', 'effective_to', 'deleted_at'],
  rule: ['id', 'tenant_id', 'code', 'source', 'payer', 'workflow_step', 'scope', 'condition', 'handling', 'provenance', 'status', 'procedure_codes', 'effective_from', 'deleted_at'],
  rule_version: ['id', 'rule_id', 'version', 'ruleset_version', 'effective_date', 'condition', 'outcome', 'reason_code', 'text'],
};

function value(row: LiveDemoSeedRow | null, key: string): unknown {
  return row?.data[key];
}

function isNullish(input: unknown): boolean {
  return input === null || input === undefined;
}

function stringArray(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : [];
}

function sameStrings(actual: unknown, expected: readonly string[]): boolean {
  const values = stringArray(actual);
  return values.length === expected.length && expected.every((item) => values.includes(item));
}

function classifyOne(
  item: string,
  candidates: LiveDemoSeedRow[],
  compatible: (row: LiveDemoSeedRow) => boolean,
  existing: Set<string>,
  unsafe: Set<string>,
  dependenciesAvailable = true,
): LiveDemoSeedRow | null {
  if (candidates.length === 0) return null;
  if (candidates.length > 1) {
    unsafe.add(`${item}:identity_conflict`);
    return null;
  }
  const missingFields = INSPECTED_FIELDS[item.split(':')[0]].filter((field) =>
    !Object.prototype.hasOwnProperty.call(candidates[0].data, field) ||
    candidates[0].data[field] === undefined);
  if (missingFields.length > 0) {
    unsafe.add(`${item}:probe_unavailable:missing_columns:${missingFields.join(',')}`);
    return null;
  }
  if (!dependenciesAvailable) {
    unsafe.add(`${item}:dependency_unavailable`);
    return null;
  }
  if (compatible(candidates[0])) {
    existing.add(item);
    return candidates[0];
  }
  unsafe.add(`${item}:identity_conflict`);
  return null;
}

function missingIdentities(items: readonly string[], existing: Set<string>, unsafe: Set<string>): string[] {
  return items.filter((item) => !existing.has(item) &&
    ![...unsafe].some((problem) => problem.startsWith(`${item}:`))).sort();
}

function unavailableProbe(scope: 'demo_data' | 'demo_rules', error: unknown): LiveDemoDataInspection {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code: unknown }).code : null;
  // Never include driver messages, query parameters, credentials, or row values.
  const safeCode = typeof code === 'string' && /^(?:P\d{4}|[0-9A-Z]{5})$/.test(code)
    ? `:${code}` : '';
  return { existingItems: [], missingItems: [], unsafeItems: [`probe:${scope}:failed${safeCode}`] };
}

/**
 * Classifies JSON snapshots selected through stable baseline keys. No Prisma
 * model projection is involved, so absent post-baseline columns cannot cause
 * P2022 before schema remediation.
 */
export function classifyLiveDemoSeedRows(rows: readonly LiveDemoSeedRow[]): LiveDemoDataInspection {
  const byKind = (kind: string) => rows.filter((row) => row.kind === kind);
  const existing = new Set<string>();
  const unsafe = new Set<string>();

  classifyOne('tenant', byKind('tenant'), (row) =>
    value(row, 'id') === DEMO_RUN_TENANT_ID &&
    value(row, 'name') === 'Demo Run Tenant' &&
    value(row, 'slug') === 'demo-run' &&
    value(row, 'status') === 'ACTIVE' &&
    value(row, 'region') === 'me-central-1' &&
    value(row, 'facility_license') === DEMO_RUN_FACILITY_ID &&
    isNullish(value(row, 'deleted_at')), existing, unsafe);

  classifyOne('facility', byKind('facility'), (row) =>
    value(row, 'id') === stableDemoUuid('demo-run-facility') &&
    value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
    value(row, 'code') === DEMO_RUN_FACILITY_ID &&
    value(row, 'name') === 'Demo Run Clinic' &&
    value(row, 'active') === true, existing, unsafe);

  const role = classifyOne('role', byKind('role'), (row) =>
    value(row, 'id') === DEMO_RUN_ELIGIBILITY_ROLE_ID &&
    value(row, 'key') === DEMO_ROLE_KEY &&
    value(row, 'name') === 'Demo Run Eligibility' &&
    value(row, 'description') === 'Demo Run Eligibility + Live Pipeline Lab' &&
    value(row, 'is_system') === true &&
    sameStrings(value(row, 'scopes'), DEMO_SCOPES), existing, unsafe);

  const users = [
    {
      item: 'app_user:reviewer', id: DEMO_RUN_CHECKIN_USER_ID,
      sub: DEMO_RUN_CHECKIN_USER_SUB, email: 'eligibility.qa@medexa.local',
      displayName: 'Eligibility Reviewer', kind: 'app_user:reviewer',
    },
    {
      item: 'app_user:operator', id: DEMO_RUN_APP_USER_ID,
      sub: DEMO_OPERATOR_SUB, email: 'demo-run@medexa.local',
      displayName: 'Demo Run Operator', kind: 'app_user:operator',
    },
  ] as const;
  for (const user of users) {
    classifyOne(user.item, byKind(user.kind), (row) =>
      value(row, 'id') === user.id &&
      value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
      value(row, 'cognito_sub') === user.sub &&
      value(row, 'email') === user.email &&
      value(row, 'display_name') === user.displayName &&
      value(row, 'status') === 'ACTIVE' &&
      value(row, 'mfa_enabled') === false &&
      isNullish(value(row, 'deleted_at')), existing, unsafe);
  }

  const mappings = [
    { item: 'user_role:reviewer', userId: DEMO_RUN_CHECKIN_USER_ID, kind: 'user_role:reviewer', id: stableDemoUuid('demo-run-checkin-user-role') },
    { item: 'user_role:operator', userId: DEMO_RUN_APP_USER_ID, kind: 'user_role:operator', id: stableDemoUuid('demo-run-app-user-role') },
  ] as const;
  for (const mapping of mappings) {
    classifyOne(mapping.item, byKind(mapping.kind), (row) =>
      value(row, 'id') === mapping.id &&
      value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
      value(row, 'user_id') === mapping.userId &&
      value(row, 'role_id') === DEMO_RUN_ELIGIBILITY_ROLE_ID &&
      role !== null, existing, unsafe, role !== null);
  }

  const payer = classifyOne(`payer:${DEMO_RUN_PAYER_CODE}`, byKind('payer'), (row) =>
    value(row, 'payer_code') === DEMO_RUN_PAYER_CODE &&
    value(row, 'name') === 'NextCare Demo' &&
    value(row, 'license') === 'INS-NC-DEMO' &&
    value(row, 'type') === 'INSURANCE' &&
    value(row, 'active') === true &&
    isNullish(value(row, 'deleted_at')), existing, unsafe);

  classifyOne(`dict_cpt:${DEMO_CPT}`, byKind('dict_cpt'), (row) =>
    value(row, 'code') === DEMO_CPT &&
    value(row, 'description') === 'Office visit, established patient' &&
    value(row, 'active') === true, existing, unsafe);
  classifyOne(`dict_icd10cm:${DEMO_ICD}`, byKind('dict_icd10cm'), (row) =>
    value(row, 'code') === DEMO_ICD &&
    value(row, 'description') === 'Acute pharyngitis, unspecified' &&
    value(row, 'active') === true, existing, unsafe);
  classifyOne(`prior_auth_policy:${DEMO_RUN_PAYER_CODE}:${DEMO_CPT}`, byKind('prior_auth_policy'), (row) =>
    value(row, 'payer') === DEMO_RUN_PAYER_CODE &&
    value(row, 'service_code') === DEMO_CPT &&
    value(row, 'service_label') === 'Office visit, established patient' &&
    value(row, 'requirement') === 'Required' &&
    sameStrings(value(row, 'required_docs'), ['Clinical notes']) &&
    value(row, 'policy_ref') === 'NEXTCARE-DEMO-99213' &&
    value(row, 'status') === 'ACTIVE' &&
    isNullish(value(row, 'deleted_at')), existing, unsafe);

  for (const definition of BRVR) {
    const candidates = byKind('brvr_rule').filter((row) =>
      value(row, 'id') === stableDemoUuid(`demo-brvr-${definition.id}`) ||
      value(row, 'ecl_vr_id') === definition.id);
    classifyOne(`brvr_rule:${definition.id}`, candidates, (row) =>
      value(row, 'id') === stableDemoUuid(`demo-brvr-${definition.id}`) &&
      value(row, 'ecl_vr_id') === definition.id &&
      value(row, 'object') === definition.object &&
      value(row, 'element') === definition.element &&
      value(row, 'rule') === definition.rule &&
      sameStrings(value(row, 'transactions'), ['Claim.Submission']) &&
      value(row, 'local') === true, existing, unsafe);
  }

  for (const profile of DEMO_PATIENT_PROFILES) {
    const patientCandidates = byKind('patient').filter((row) =>
      value(row, 'id') === stableDemoUuid(`demo-patient-${profile.key}`) ||
      (value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
       value(row, 'emirates_id_hash') === hashValue(profile.emiratesId)));
    const patient = classifyOne(`patient:${profile.key}`, patientCandidates, (row) =>
      value(row, 'id') === stableDemoUuid(`demo-patient-${profile.key}`) &&
      value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
      value(row, 'emirates_id_hash') === hashValue(profile.emiratesId) &&
      value(row, 'mrn') === profile.mrn &&
      String(value(row, 'date_of_birth')).slice(0, 10) === profile.dateOfBirth &&
      value(row, 'gender') === profile.gender &&
      value(row, 'nationality') === 'AE' &&
      value(row, 'source') === 'DEMO_RUN' &&
      isNullish(value(row, 'deleted_at')), existing, unsafe);
    const coverageCandidates = byKind('coverage').filter((row) =>
      value(row, 'id') === stableDemoUuid(`demo-coverage-${profile.key}`) ||
      (value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
       value(row, 'member_id_hash') === hashValue(profile.memberId)));
    classifyOne(`coverage:${profile.key}`, coverageCandidates, (row) =>
      value(row, 'id') === stableDemoUuid(`demo-coverage-${profile.key}`) &&
      value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
      value(row, 'payer_id') === value(payer, 'id') &&
      value(row, 'patient_id') === value(patient, 'id') &&
      value(row, 'member_id_hash') === hashValue(profile.memberId) &&
      value(row, 'plan_name') === `DEMO-${profile.key}` &&
      value(row, 'network_status') === 'IN_NETWORK' &&
      value(row, 'status') === 'ACTIVE' &&
      String(value(row, 'effective_from')).slice(0, 10) === '2026-01-01' &&
      String(value(row, 'effective_to')).slice(0, 10) === '2026-12-31' &&
      isNullish(value(row, 'deleted_at')), existing, unsafe, payer !== null && patient !== null);
  }

  return {
    existingItems: [...existing].sort(),
    missingItems: missingIdentities(LIVE_DEMO_REQUIRED_DATA_ITEMS, existing, unsafe),
    unsafeItems: [...unsafe].sort(),
  };
}

type RawClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function inspectLiveDemoSeedRaw(client: RawClient): Promise<LiveDemoDataInspection> {
  try {
    return await inspectLiveDemoSeedSnapshot(client);
  } catch (error: unknown) {
    return unavailableProbe('demo_data', error);
  }
}

async function inspectLiveDemoSeedSnapshot(client: RawClient): Promise<LiveDemoDataInspection> {
  const tables = await client.$queryRaw<Array<{ table_name: string }>>(Prisma.sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND table_name IN (${Prisma.join([...REQUIRED_TABLES])})
  `);
  const presentTables = new Set(tables.map((row) => row.table_name));
  const missingTables = REQUIRED_TABLES.filter((table) => !presentTables.has(table));
  if (missingTables.length > 0) {
    return {
      existingItems: [],
      missingItems: [],
      unsafeItems: missingTables.map((table) => `table:${table}:missing`),
    };
  }

  const visibility = await client.$queryRaw<Array<{ table_name: string; visibility_authoritative: boolean }>>(Prisma.sql`
    SELECT c.relname AS table_name,
      (has_table_privilege(c.oid, 'SELECT') AND
       (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
       OR (pg_has_role(current_user, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity)))
       AS visibility_authoritative
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname IN (${Prisma.join([...REQUIRED_TABLES])})
  `);
  const hidden = REQUIRED_TABLES.filter((table) =>
    visibility.filter((row) => row.table_name === table).length !== 1 ||
    visibility.find((row) => row.table_name === table)?.visibility_authoritative !== true);
  if (hidden.length > 0) {
    return {
      existingItems: [],
      missingItems: [],
      unsafeItems: hidden.map((table) => `table:${table}:visibility_not_authoritative`),
    };
  }

  const patientIds = DEMO_PATIENT_PROFILES.map((profile) => stableDemoUuid(`demo-patient-${profile.key}`));
  const patientHashes = DEMO_PATIENT_PROFILES.map((profile) => hashValue(profile.emiratesId));
  const coverageIds = DEMO_PATIENT_PROFILES.map((profile) => stableDemoUuid(`demo-coverage-${profile.key}`));
  const memberHashes = DEMO_PATIENT_PROFILES.map((profile) => hashValue(profile.memberId));
  const rows = await client.$queryRaw<LiveDemoSeedRow[]>(Prisma.sql`
    SELECT 'tenant'::text AS kind, to_jsonb(t) AS data FROM tenant t
      WHERE t.id = ${DEMO_RUN_TENANT_ID}::uuid OR t.slug = 'demo-run'
    UNION ALL SELECT 'facility', to_jsonb(f) FROM facility f
      WHERE f.id = ${stableDemoUuid('demo-run-facility')}::uuid
         OR (f.tenant_id = ${DEMO_RUN_TENANT_ID}::uuid AND f.code = ${DEMO_RUN_FACILITY_ID})
    UNION ALL SELECT 'role', to_jsonb(r) FROM role r
      WHERE r.id = ${DEMO_RUN_ELIGIBILITY_ROLE_ID}::uuid OR r.key = ${DEMO_ROLE_KEY}
    UNION ALL SELECT CASE WHEN u.id = ${DEMO_RUN_CHECKIN_USER_ID}::uuid OR u.cognito_sub = ${DEMO_RUN_CHECKIN_USER_SUB}
                          THEN 'app_user:reviewer' ELSE 'app_user:operator' END, to_jsonb(u)
      FROM app_user u WHERE u.id IN (${DEMO_RUN_CHECKIN_USER_ID}::uuid, ${DEMO_RUN_APP_USER_ID}::uuid)
         OR u.cognito_sub IN (${DEMO_RUN_CHECKIN_USER_SUB}, ${DEMO_OPERATOR_SUB})
    UNION ALL SELECT CASE WHEN ur.user_id = ${DEMO_RUN_CHECKIN_USER_ID}::uuid
                          THEN 'user_role:reviewer' ELSE 'user_role:operator' END, to_jsonb(ur)
      FROM user_role ur WHERE ur.id IN (${stableDemoUuid('demo-run-checkin-user-role')}::uuid, ${stableDemoUuid('demo-run-app-user-role')}::uuid)
         OR (ur.tenant_id = ${DEMO_RUN_TENANT_ID}::uuid
             AND ur.user_id IN (${DEMO_RUN_CHECKIN_USER_ID}::uuid, ${DEMO_RUN_APP_USER_ID}::uuid))
    UNION ALL SELECT 'payer', to_jsonb(p) FROM payer p WHERE p.payer_code = ${DEMO_RUN_PAYER_CODE}
    UNION ALL SELECT 'dict_cpt', to_jsonb(c) FROM dict_cpt c WHERE c.code = ${DEMO_CPT}
    UNION ALL SELECT 'dict_icd10cm', to_jsonb(i) FROM dict_icd10cm i WHERE i.code = ${DEMO_ICD}
    UNION ALL SELECT 'prior_auth_policy', to_jsonb(pap) FROM prior_auth_policy pap
      WHERE pap.payer = ${DEMO_RUN_PAYER_CODE} AND pap.service_code = ${DEMO_CPT}
    UNION ALL SELECT 'brvr_rule', to_jsonb(b) FROM brvr_rule b
      WHERE b.ecl_vr_id IN (${Prisma.join([...DEMO_BRVR_IDS])})
         OR b.id IN (${Prisma.join(DEMO_BRVR_IDS.map((id) => Prisma.sql`${stableDemoUuid(`demo-brvr-${id}`)}::uuid`))})
    UNION ALL SELECT 'patient', to_jsonb(p)
      FROM patient p WHERE p.id IN (${Prisma.join(patientIds.map((id) => Prisma.sql`${id}::uuid`))})
         OR (p.tenant_id = ${DEMO_RUN_TENANT_ID}::uuid AND p.emirates_id_hash IN (${Prisma.join(patientHashes)}))
    UNION ALL SELECT 'coverage', to_jsonb(c)
      FROM coverage c WHERE c.id IN (${Prisma.join(coverageIds.map((id) => Prisma.sql`${id}::uuid`))})
         OR (c.tenant_id = ${DEMO_RUN_TENANT_ID}::uuid AND c.member_id_hash IN (${Prisma.join(memberHashes)}))
  `);
  return classifyLiveDemoSeedRows(rows);
}

export const LIVE_DEMO_RULE_ITEMS = DEMO_EXECUTABLE_RULE_DEFINITIONS.flatMap((definition) => [
  `rule:${definition.code}`,
  `rule_version:${definition.code}:${definition.version.version}`,
]);

export function classifyLiveDemoRuleRows(rows: readonly LiveDemoSeedRow[]): LiveDemoDataInspection {
  const existing = new Set<string>();
  const unsafe = new Set<string>();
  for (const definition of DEMO_EXECUTABLE_RULE_DEFINITIONS) {
    const ruleItem = `rule:${definition.code}`;
    const candidates = rows.filter((row) => row.kind === 'rule' && (
      value(row, 'id') === definition.id ||
      (value(row, 'tenant_id') === DEMO_RUN_TENANT_ID && value(row, 'code') === definition.code)
    ));
    const rule = classifyOne(ruleItem, candidates, (row) =>
      value(row, 'id') === definition.id &&
      value(row, 'tenant_id') === DEMO_RUN_TENANT_ID &&
      value(row, 'code') === definition.code &&
      value(row, 'source') === definition.source &&
      value(row, 'payer') === definition.payer &&
      value(row, 'workflow_step') === definition.workflowStep &&
      value(row, 'scope') === definition.scope &&
      value(row, 'condition') === definition.condition &&
      value(row, 'handling') === definition.handling &&
      value(row, 'provenance') === definition.provenance &&
      value(row, 'status') === definition.status &&
      sameStrings(value(row, 'procedure_codes'), definition.procedureCodes) &&
      String(value(row, 'effective_from')).slice(0, 10) === definition.effectiveFrom &&
      isNullish(value(row, 'deleted_at')), existing, unsafe);

    const versionItem = `rule_version:${definition.code}:${definition.version.version}`;
    const versions = rows.filter((row) => row.kind === 'rule_version' && (
      value(row, 'id') === definition.version.id ||
      (value(row, 'rule_id') === definition.id &&
       Number(value(row, 'version')) === definition.version.version)
    ));
    classifyOne(versionItem, versions, (row) =>
      rule !== null &&
      value(row, 'id') === definition.version.id &&
      value(row, 'rule_id') === definition.id &&
      Number(value(row, 'version')) === definition.version.version &&
      value(row, 'ruleset_version') === definition.version.rulesetVersion &&
      String(value(row, 'effective_date')).slice(0, 10) === definition.version.effectiveDate &&
      value(row, 'condition') === definition.version.condition &&
      value(row, 'outcome') === definition.version.outcome &&
      value(row, 'reason_code') === definition.version.reasonCode &&
      value(row, 'text') === definition.version.text, existing, unsafe, rule !== null);
  }
  return {
    existingItems: [...existing].sort(),
    missingItems: missingIdentities(LIVE_DEMO_RULE_ITEMS, existing, unsafe),
    unsafeItems: [...unsafe].sort(),
  };
}

export async function inspectLiveDemoRulesRaw(client: RawClient): Promise<LiveDemoDataInspection> {
  try {
    return await inspectLiveDemoRulesSnapshot(client);
  } catch (error: unknown) {
    return unavailableProbe('demo_rules', error);
  }
}

async function inspectLiveDemoRulesSnapshot(client: RawClient): Promise<LiveDemoDataInspection> {
  const tableRows = await client.$queryRaw<Array<{ table_name: string }>>(Prisma.sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND table_name IN ('rule', 'rule_version')
  `);
  if (tableRows.length !== 2 || !['rule', 'rule_version'].every((table) =>
    tableRows.some((row) => row.table_name === table))) {
    return {
      existingItems: [], missingItems: [],
      unsafeItems: ['table:rule_or_rule_version:missing'],
    };
  }
  const visibility = await client.$queryRaw<Array<{ table_name: string; visibility_authoritative: boolean }>>(Prisma.sql`
    SELECT c.relname AS table_name,
      (has_table_privilege(c.oid, 'SELECT') AND
       (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
       OR (pg_has_role(current_user, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity)))
       AS visibility_authoritative
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname IN ('rule', 'rule_version')
  `);
  if (visibility.length !== 2 || !['rule', 'rule_version'].every((table) =>
    visibility.some((row) => row.table_name === table && row.visibility_authoritative === true))) {
    return {
      existingItems: [], missingItems: [],
      unsafeItems: ['table:rule_or_rule_version:visibility_not_authoritative'],
    };
  }
  const ruleIds = DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.id);
  const codes = DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.code);
  const versionIds = DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.version.id);
  const rows = await client.$queryRaw<LiveDemoSeedRow[]>(Prisma.sql`
    SELECT 'rule'::text AS kind, to_jsonb(r) AS data FROM rule r
      WHERE r.id IN (${Prisma.join(ruleIds.map((id) => Prisma.sql`${id}::uuid`))})
         OR (r.tenant_id = ${DEMO_RUN_TENANT_ID}::uuid AND r.code IN (${Prisma.join(codes)}))
    UNION ALL SELECT 'rule_version', to_jsonb(rv) FROM rule_version rv
      WHERE rv.id IN (${Prisma.join(versionIds.map((id) => Prisma.sql`${id}::uuid`))})
         OR (rv.rule_id IN (${Prisma.join(ruleIds.map((id) => Prisma.sql`${id}::uuid`))}) AND rv.version = 1)
  `);
  return classifyLiveDemoRuleRows(rows);
}

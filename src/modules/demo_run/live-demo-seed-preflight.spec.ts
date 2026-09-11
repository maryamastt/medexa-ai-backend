import {
  classifyLiveDemoRuleRows,
  classifyLiveDemoSeedRows,
  inspectLiveDemoSeedRaw,
  inspectLiveDemoRulesRaw,
  type LiveDemoSeedRow,
} from './live-demo-seed-preflight';
import {
  DEMO_ROLE_KEY,
  DEMO_SCOPES,
  LIVE_DEMO_REQUIRED_DATA_ITEMS,
} from './live-demo-data.bootstrap';
import {
  DEMO_RUN_CHECKIN_USER_ID,
  DEMO_RUN_CHECKIN_USER_SUB,
  DEMO_RUN_ELIGIBILITY_ROLE_ID,
  DEMO_RUN_TENANT_ID,
  DEMO_RUN_PAYER_CODE,
} from './demo-run.constants';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS, stableDemoUuid } from './demo-rule-definitions';
import { DEMO_PATIENT_PROFILES } from './profiles/demo-patient-profiles';
import { hashValue } from '../patients/utils/emirates-id.util';

function row(kind: string, data: Record<string, unknown>): LiveDemoSeedRow {
  return { kind, data };
}

describe('pre-schema live demo seed inspection', () => {
  it('preserves an existing compatible role without proposing a replacement', () => {
    const report = classifyLiveDemoSeedRows([row('role', {
      id: DEMO_RUN_ELIGIBILITY_ROLE_ID,
      key: DEMO_ROLE_KEY,
      name: 'Demo Run Eligibility',
      description: 'Demo Run Eligibility + Live Pipeline Lab',
      is_system: true,
      scopes: [...DEMO_SCOPES],
    })]);
    expect(report.existingItems).toContain('role');
    expect(report.missingItems).not.toContain('role');
    expect(report.unsafeItems).toEqual([]);
  });

  it('fails closed instead of rewriting existing role scopes', () => {
    const report = classifyLiveDemoSeedRows([row('role', {
      id: DEMO_RUN_ELIGIBILITY_ROLE_ID,
      key: DEMO_ROLE_KEY,
      name: 'Demo Run Eligibility',
      description: 'Demo Run Eligibility + Live Pipeline Lab',
      is_system: true,
      scopes: ['eligibility:read'],
    })]);
    expect(report.unsafeItems).toEqual(['role:identity_conflict']);
    expect(report.missingItems).not.toContain('role');
  });

  it('fails closed instead of reassigning an existing app_user tenant', () => {
    const report = classifyLiveDemoSeedRows([row('app_user:reviewer', {
      id: DEMO_RUN_CHECKIN_USER_ID,
      tenant_id: '99999999-9999-4999-8999-999999999999',
      cognito_sub: DEMO_RUN_CHECKIN_USER_SUB,
      email: 'eligibility.qa@medexa.local',
      display_name: 'Eligibility Reviewer',
      status: 'ACTIVE',
      mfa_enabled: false,
      deleted_at: null,
    })]);
    expect(report.unsafeItems).toEqual(['app_user:reviewer:identity_conflict']);
  });

  it('reports a missing seed identity as insertable without treating it as unsafe', () => {
    const report = classifyLiveDemoSeedRows([]);
    expect(report.missingItems).toEqual([...LIVE_DEMO_REQUIRED_DATA_ITEMS].sort());
    expect(report.unsafeItems).toEqual([]);
  });

  it('uses only raw SQL catalog/row snapshots before schema repair', async () => {
    const requiredTables = [
      'tenant', 'facility', 'role', 'app_user', 'user_role', 'payer', 'dict_cpt',
      'dict_icd10cm', 'prior_auth_policy', 'brvr_rule', 'patient', 'coverage',
    ];
    const queryRaw = jest.fn()
      .mockResolvedValueOnce(requiredTables.map((table_name) => ({ table_name })))
      .mockResolvedValueOnce(requiredTables.map((table_name) => ({
        table_name, visibility_authoritative: true,
      })))
      .mockResolvedValueOnce([]);
    const report = await inspectLiveDemoSeedRaw({ $queryRaw: queryRaw } as never);
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(report.unsafeItems).toEqual([]);
    expect(report.missingItems).toHaveLength(LIVE_DEMO_REQUIRED_DATA_ITEMS.length);
  });
});

describe('canonical demo rule identity preflight', () => {
  it('preserves compatible canonical rules and versions', () => {
    const rows = DEMO_EXECUTABLE_RULE_DEFINITIONS.flatMap((definition) => [
      row('rule', {
        id: definition.id, tenant_id: DEMO_RUN_TENANT_ID, code: definition.code,
        source: definition.source, payer: definition.payer,
        workflow_step: definition.workflowStep, scope: definition.scope,
        condition: definition.condition, handling: definition.handling,
        provenance: definition.provenance, status: definition.status,
        procedure_codes: [...definition.procedureCodes],
        effective_from: definition.effectiveFrom, deleted_at: null,
      }),
      row('rule_version', {
        id: definition.version.id, rule_id: definition.id,
        version: definition.version.version,
        ruleset_version: definition.version.rulesetVersion,
        effective_date: definition.version.effectiveDate,
        condition: definition.version.condition, outcome: definition.version.outcome,
        reason_code: definition.version.reasonCode, text: definition.version.text,
      }),
    ]);
    const report = classifyLiveDemoRuleRows(rows);
    expect(report.missingItems).toEqual([]);
    expect(report.unsafeItems).toEqual([]);
  });

  it('fails closed on conflicting canonical rule content', () => {
    const definition = DEMO_EXECUTABLE_RULE_DEFINITIONS[0];
    const report = classifyLiveDemoRuleRows([row('rule', {
      id: definition.id, tenant_id: DEMO_RUN_TENANT_ID, code: definition.code,
      source: definition.source, payer: definition.payer,
      workflow_step: definition.workflowStep, scope: definition.scope,
      condition: definition.condition, handling: 'conflicting handling',
      provenance: definition.provenance, status: definition.status,
      procedure_codes: [...definition.procedureCodes],
      effective_from: definition.effectiveFrom, deleted_at: null,
    })]);
    expect(report.unsafeItems).toContain(`rule:${definition.code}:identity_conflict`);
  });
});

// These fixtures cover every identity named in the retained report. They are
// synthetic canonical rows, not claims about unobserved live business values.
function reportedDataFixtures(): Array<{ item: string; field: string; value: LiveDemoSeedRow }> {
  const brvr = [
    { id: 'ECL-VR-017', object: 'Diagnosis', element: 'Type', rule: 'A claim must have exactly one Principal Diagnosis.' },
    { id: 'ECL-VR-014', object: 'Claim', element: 'Gross', rule: 'Gross amount must be greater than or equal to PatientShare + Net.' },
    { id: 'ECL-VR-043', object: 'Activity', element: 'Clinician', rule: 'Clinician ID must be a valid DHA license format.' },
  ].map((definition) => ({
    item: `brvr_rule:${definition.id}`, field: 'rule', value: row('brvr_rule', {
      id: stableDemoUuid(`demo-brvr-${definition.id}`), ecl_vr_id: definition.id,
      object: definition.object, element: definition.element, rule: definition.rule,
      transactions: ['Claim.Submission'], local: true,
    }),
  }));
  const profiles = DEMO_PATIENT_PROFILES.flatMap((profile) => [
    { item: `patient:${profile.key}`, field: 'mrn', value: row('patient', {
      id: stableDemoUuid(`demo-patient-${profile.key}`), tenant_id: DEMO_RUN_TENANT_ID,
      emirates_id_hash: hashValue(profile.emiratesId), mrn: profile.mrn,
      date_of_birth: profile.dateOfBirth, gender: profile.gender,
      nationality: 'AE', source: 'DEMO_RUN', deleted_at: null,
    }) },
    { item: `coverage:${profile.key}`, field: 'status', value: row('coverage', {
      id: stableDemoUuid(`demo-coverage-${profile.key}`), tenant_id: DEMO_RUN_TENANT_ID,
      patient_id: stableDemoUuid(`demo-patient-${profile.key}`), payer_id: 'synthetic-payer',
      member_id_hash: hashValue(profile.memberId), plan_name: `DEMO-${profile.key}`,
      network_status: 'IN_NETWORK', status: 'ACTIVE', effective_from: '2026-01-01',
      effective_to: '2026-12-31', deleted_at: null,
    }) },
  ]);
  return [...brvr, ...profiles, {
    item: `prior_auth_policy:${DEMO_RUN_PAYER_CODE}:99213`, field: 'status',
    value: row('prior_auth_policy', {
      payer: DEMO_RUN_PAYER_CODE, service_code: '99213',
      service_label: 'Office visit, established patient', requirement: 'Required',
      required_docs: ['Clinical notes'], policy_ref: 'NEXTCARE-DEMO-99213',
      status: 'ACTIVE', deleted_at: null,
    }),
  }];
}

function reportedRuleFixtures(): Array<{ item: string; field: string; value: LiveDemoSeedRow }> {
  return DEMO_EXECUTABLE_RULE_DEFINITIONS.flatMap((definition) => [
    { item: `rule:${definition.code}`, field: 'condition', value: row('rule', {
      id: definition.id, tenant_id: DEMO_RUN_TENANT_ID, code: definition.code,
      source: definition.source, payer: definition.payer, workflow_step: definition.workflowStep,
      scope: definition.scope, condition: definition.condition, handling: definition.handling,
      provenance: definition.provenance, status: definition.status,
      procedure_codes: [...definition.procedureCodes], effective_from: definition.effectiveFrom,
      deleted_at: null,
    }) },
    { item: `rule_version:${definition.code}:1`, field: 'condition', value: row('rule_version', {
      id: definition.version.id, rule_id: definition.id, version: definition.version.version,
      ruleset_version: definition.version.rulesetVersion, effective_date: definition.version.effectiveDate,
      condition: definition.version.condition, outcome: definition.version.outcome,
      reason_code: definition.version.reasonCode, text: definition.version.text,
    }) },
  ]);
}

const payerFixture = () => row('payer', {
  id: 'synthetic-payer', payer_code: DEMO_RUN_PAYER_CODE, name: 'NextCare Demo',
  license: 'INS-NC-DEMO', type: 'INSURANCE', active: true, deleted_at: null,
});

describe('retained twelve data and four rule identity flags', () => {
  const cases = [
    ...reportedDataFixtures().map((fixture) => ({ ...fixture, kind: 'data' })),
    ...reportedRuleFixtures().map((fixture) => ({ ...fixture, kind: 'rule' })),
  ];
  const inspect = (kind: string, rows: LiveDemoSeedRow[]) => kind === 'data'
    ? classifyLiveDemoSeedRows(rows) : classifyLiveDemoRuleRows(rows);
  const rowsFor = (kind: string) => kind === 'data'
    ? [payerFixture(), ...reportedDataFixtures().map((fixture) => fixture.value)]
    : reportedRuleFixtures().map((fixture) => fixture.value);

  it('covers all sixteen retained flags without assuming live row values', () => {
    expect(reportedDataFixtures()).toHaveLength(12);
    expect(reportedRuleFixtures()).toHaveLength(4);
  });

  it.each(cases)('accepts complete compatible evidence for $item', ({ item, kind }) => {
    const report = inspect(kind, rowsFor(kind));
    expect(report.existingItems).toContain(item);
    expect(report.missingItems).not.toContain(item);
    expect(report.unsafeItems).toEqual([]);
  });

  it.each(cases)('distinguishes absent physical fields for $item', ({ item, kind, field, value }) => {
    const rows = rowsFor(kind);
    const target = rows.find((candidate) => candidate.kind === value.kind &&
      (candidate.data.id ? candidate.data.id === value.data.id : candidate.data.payer === value.data.payer))!;
    delete target.data[field];
    const report = inspect(kind, rows);
    expect(report.unsafeItems).toContain(`${item}:probe_unavailable:missing_columns:${field}`);
    expect(report.unsafeItems).not.toContain(`${item}:identity_conflict`);
    expect(report.missingItems).not.toContain(item);
  });

  it.each(cases)('keeps verified content conflicts blocked for $item', ({ item, kind, field, value }) => {
    const rows = rowsFor(kind);
    const target = rows.find((candidate) => candidate.kind === value.kind &&
      (candidate.data.id ? candidate.data.id === value.data.id : candidate.data.payer === value.data.payer))!;
    target.data[field] = 'verified-incompatible-value';
    const report = inspect(kind, rows);
    expect(report.unsafeItems).toContain(`${item}:identity_conflict`);
    expect(report.existingItems).not.toContain(item);
    expect(report.missingItems).not.toContain(item);
  });

  it('retains alternate IDs and cross-tenant identities as blockers without remapping', () => {
    const rows = rowsFor('data');
    const patient = rows.find((candidate) => candidate.kind === 'patient')!;
    patient.data.id = '99999999-9999-4999-8999-999999999999';
    const alternateId = classifyLiveDemoSeedRows(rows);
    expect(alternateId.unsafeItems).toContain('patient:DEMO-1:identity_conflict');
    patient.data.id = stableDemoUuid('demo-patient-DEMO-1');
    patient.data.tenant_id = '99999999-9999-4999-8999-999999999999';
    expect(classifyLiveDemoSeedRows(rows).unsafeItems).toContain('patient:DEMO-1:identity_conflict');
  });

  it('does not attribute an unavailable parent proof to its child row identity', () => {
    const dataRows = rowsFor('data');
    delete dataRows.find((candidate) => candidate.kind === 'patient')!.data.source;
    expect(classifyLiveDemoSeedRows(dataRows).unsafeItems).toContain('coverage:DEMO-1:dependency_unavailable');
    const ruleRows = rowsFor('rule');
    delete ruleRows.find((candidate) => candidate.kind === 'rule')!.data.status;
    expect(classifyLiveDemoRuleRows(ruleRows).unsafeItems).toContain('rule_version:DEMO-ELIG-001:1:dependency_unavailable');
  });
});

describe('unavailable raw identity probes', () => {
  const dataTables = ['tenant', 'facility', 'role', 'app_user', 'user_role', 'payer',
    'dict_cpt', 'dict_icd10cm', 'prior_auth_policy', 'brvr_rule', 'patient', 'coverage'];
  const variants = [
    { scope: 'demo_data', inspect: inspectLiveDemoSeedRaw, tables: dataTables },
    { scope: 'demo_rules', inspect: inspectLiveDemoRulesRaw, tables: ['rule', 'rule_version'] },
  ];

  it.each(variants)('never treats a failed $scope query as missing rows or identities', async ({ scope, inspect, tables }) => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce(tables.map((table_name) => ({ table_name })))
      .mockResolvedValueOnce(tables.map((table_name) => ({ table_name, visibility_authoritative: true })))
      .mockRejectedValueOnce(Object.assign(new Error('sensitive driver message'), { code: '42703' }));
    const report = await inspect({ $queryRaw: queryRaw } as never);
    expect(report).toEqual({ existingItems: [], missingItems: [], unsafeItems: [`probe:${scope}:failed:42703`] });
    expect(JSON.stringify(report)).not.toContain('sensitive');
  });

  it.each(variants)('does not read tenant-filtered $scope data as globally absent', async ({ inspect, tables }) => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce(tables.map((table_name) => ({ table_name })))
      .mockResolvedValueOnce(tables.map((table_name) => ({ table_name, visibility_authoritative: false })));
    const report = await inspect({ $queryRaw: queryRaw } as never);
    expect(report.missingItems).toEqual([]);
    expect(report.unsafeItems.every((item) => item.includes('visibility_not_authoritative'))).toBe(true);
    expect(queryRaw).toHaveBeenCalledTimes(2);
    const sql = queryRaw.mock.calls[1][0].sql as string;
    expect(sql).toContain("has_table_privilege(c.oid, 'SELECT')");
    expect(sql).toContain("pg_has_role(current_user, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity");
  });

  it.each(variants)('does not treat unavailable $scope catalog evidence as row absence', async ({ inspect }) => {
    const queryRaw = jest.fn().mockResolvedValueOnce([]);
    const report = await inspect({ $queryRaw: queryRaw } as never);
    expect(report.missingItems).toEqual([]);
    expect(report.unsafeItems.length).toBeGreaterThan(0);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});

import {
  classifyLiveDemoRuleRows,
  classifyLiveDemoSeedRows,
  inspectLiveDemoSeedRaw,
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
} from './demo-run.constants';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from './demo-rule-definitions';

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
    expect(report.missingItems).toContain('role');
  });

  it('fails closed instead of reassigning an existing app_user tenant', () => {
    const report = classifyLiveDemoSeedRows([row('app_user:reviewer', {
      id: DEMO_RUN_CHECKIN_USER_ID,
      tenant_id: '99999999-9999-4999-8999-999999999999',
      cognito_sub: DEMO_RUN_CHECKIN_USER_SUB,
      email: 'eligibility.qa@medexa.local',
      display_name: 'Eligibility Reviewer',
      status: 'ACTIVE',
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

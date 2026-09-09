import {
  formatRemediationReport,
  runLiveDemoRemediation,
  type RemediationDependencies,
} from './remediate-live-demo';
import {
  AUTHORITATIVE_SCHEMA_SHA256,
  KNOWN_BLOCKED_RULE_VERSION_OBJECT,
  LIVE_AURORA_COLUMN_OBJECTS,
  LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT,
  type DriftObjectResult,
  type LiveAuroraDriftReport,
} from './live-aurora-drift';
import { ddlHash, repairDefinitionFor } from './live-demo-schema';
import type { LiveDemoDataInspection } from '../modules/demo_run/live-demo-data.bootstrap';

const expression = `CASE
  WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
  ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
END`;

function result(
  object: string,
  classification: DriftObjectResult['classification'],
): DriftObjectResult {
  const definition = repairDefinitionFor(object);
  const unique = LIVE_AURORA_UNIQUE_INDEXES.find((entry) => entry.object === object);
  return {
    object,
    kind: object === MEASURED_MINUTES_OBJECT
      ? 'generated_column'
      : object.startsWith('unique:') ? 'unique_index' : 'column',
    classification,
    sourceMigration: definition?.sourceMigration ?? unique?.sourceMigration ?? '0_squashed_baseline',
    repairDdlHash: definition ? ddlHash(definition.ddl) : null,
    actualDatabaseName: classification === 'PRESENT_COMPLIANT' ? object.split('.').at(-1)! : null,
    reason: classification,
  };
}

function schema(
  repairs: string[] = [],
  options: { blocked?: boolean; unexpectedUnsafe?: string[] } = {},
): LiveAuroraDriftReport {
  const classifications = new Map<string, DriftObjectResult['classification']>();
  for (const object of repairs) {
    classifications.set(object, object === MEASURED_MINUTES_OBJECT
      ? 'MISMATCHED_SAFE_REPAIR'
      : 'MISSING_SAFE_ADDITIVE');
  }
  if (options.blocked !== false) {
    classifications.set(KNOWN_BLOCKED_RULE_VERSION_OBJECT, 'UNSAFE_REQUIRES_DATA_ACTION');
  }
  for (const object of options.unexpectedUnsafe ?? []) {
    classifications.set(object, 'UNSAFE_REQUIRES_DATA_ACTION');
  }
  const names = [
    ...LIVE_AURORA_COLUMN_OBJECTS,
    ...LIVE_AURORA_UNIQUE_INDEXES.map((entry) => entry.object),
    MEASURED_MINUTES_OBJECT,
  ];
  return {
    expectedObjectCount: 48,
    classifiedObjectCount: 48,
    allObjectsClassified: true,
    writesAllowed: false,
    objects: names.map((object) => result(
      object,
      classifications.get(object) ?? 'PRESENT_COMPLIANT',
    )),
  };
}

function inspection(
  existingItems: string[] = ['tenant'],
  missingItems: string[] = [],
  unsafeItems: string[] = [],
): LiveDemoDataInspection {
  return { existingItems, missingItems, unsafeItems };
}

function fixture(repairs: string[] = []) {
  const state = {
    currentSchema: schema(repairs),
    committed: [] as string[],
    callOrder: [] as string[],
  };
  const dependencies: RemediationDependencies = {
    ensureConnected: jest.fn(async () => true),
    verifySources: jest.fn(async () => ({
      objectCount: 48 as const,
      canonicalMeasuredMinutesExpression: expression,
      schemaSha256: AUTHORITATIVE_SCHEMA_SHA256,
    })),
    auditSchema: jest.fn(async () => state.currentSchema),
    preflightData: jest.fn(async () => {
      state.callOrder.push('data-preflight');
      return inspection(['tenant'], ['facility']);
    }),
    preflightRules: jest.fn(async () => {
      state.callOrder.push('rule-preflight');
      return inspection([], ['rule:DEMO-ELIG-001']);
    }),
    applyTransaction: jest.fn(async (items) => {
      state.callOrder.push('apply');
      state.committed.push(...items.map((item) => item.object));
      state.currentSchema = schema([]);
      return {
        schemaAfter: state.currentSchema,
        repairedObjects: items.map((item) => item.object),
        dataAfter: {
          mode: 'apply' as const, requiredCount: 1, existingCount: 1,
          missingBefore: ['facility'], appliedItems: ['facility'], missingAfter: [],
          unsafeItems: [], complete: true,
        },
        bootstrap: {
          mode: 'apply' as const,
          tenantId: '00000000-0000-4000-8000-000000000001',
          rulesCreated: 2, versionsCreated: 2, items: [],
        },
      };
    }),
    verifyRules: jest.fn(async () => ({
      canonicalRuleCount: 2, canonicalVersionCount: 2, executableRuleCount: 2,
      tenantRuleCount: 2, tenantVersionCount: 2,
    })),
    hydrateRules: jest.fn(async () => ({
      hydrated: true, executableRuleCount: 2, versionCount: 2, brvrCount: 3,
    })),
    runE2e: jest.fn(async () => undefined),
  };
  return { dependencies, state };
}

describe('production-safe live demo remediation orchestration', () => {
  it('uses raw preflights and performs zero writes in dry-run mode', async () => {
    const { dependencies, state } = fixture(['rule.procedure_codes']);
    const report = await runLiveDemoRemediation(dependencies);

    expect(report).toMatchObject({
      mode: 'dry-run', failureCode: null,
      plannedRepairs: ['rule.procedure_codes'],
      blockedObjects: [KNOWN_BLOCKED_RULE_VERSION_OBJECT],
    });
    expect(state.callOrder).toEqual(['data-preflight', 'rule-preflight']);
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
    expect(dependencies.verifyRules).not.toHaveBeenCalled();
  });

  it('performs every safety preflight before the apply transaction', async () => {
    const { dependencies, state } = fixture([
      'rule.procedure_codes', MEASURED_MINUTES_OBJECT,
      LIVE_AURORA_UNIQUE_INDEXES[0].object,
    ]);
    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(report.failureCode).toBeNull();
    expect(state.callOrder).toEqual(['data-preflight', 'rule-preflight', 'apply']);
    expect(state.committed).toEqual([
      'rule.procedure_codes',
      LIVE_AURORA_UNIQUE_INDEXES[0].object,
      MEASURED_MINUTES_OBJECT,
    ]);
  });

  it('explicitly leaves the known duplicate rule_version key blocked', async () => {
    const { dependencies } = fixture(['rule.procedure_codes']);
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBeNull();
    expect(report.blockedObjects).toEqual([KNOWN_BLOCKED_RULE_VERSION_OBJECT]);
    expect(report.repairedObjects).not.toContain(KNOWN_BLOCKED_RULE_VERSION_OBJECT);
  });

  it('fails closed before all writes for an unexpected unsafe schema object', async () => {
    const { dependencies, state } = fixture(['rule.procedure_codes']);
    state.currentSchema = schema(['rule.procedure_codes'], {
      unexpectedUnsafe: ['patient.emirates_id'],
    });
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBe('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });

  it('fails closed before schema writes when an existing seed identity conflicts', async () => {
    const { dependencies } = fixture(['rule.procedure_codes']);
    dependencies.preflightData = jest.fn(async () => inspection(
      [], ['app_user:reviewer'], ['app_user:reviewer:identity_conflict'],
    ));
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBe('DEMO_DATA_UNSAFE');
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });

  it('reports a transactional apply failure without running verification or E2E', async () => {
    const { dependencies, state } = fixture(['rule.procedure_codes']);
    dependencies.applyTransaction = jest.fn(async (items) => {
      const staged = items.map((item) => item.object);
      expect(staged).toEqual(['rule.procedure_codes']);
      throw new Error('rolled back');
    });
    const report = await runLiveDemoRemediation(dependencies, { apply: true, runE2e: true });
    expect(report.failureCode).toBe('APPLY_TRANSACTION_FAILED');
    expect(state.committed).toEqual([]);
    expect(dependencies.verifyRules).not.toHaveBeenCalled();
    expect(dependencies.runE2e).not.toHaveBeenCalled();
  });

  it('is idempotent when rerun after all safe objects and seed rows are present', async () => {
    const { dependencies, state } = fixture([]);
    dependencies.preflightData = jest.fn(async () => inspection(['all'], [], []));
    dependencies.preflightRules = jest.fn(async () => inspection(['all'], [], []));
    const first = await runLiveDemoRemediation(dependencies, { apply: true });
    const second = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(first.failureCode).toBeNull();
    expect(second).toMatchObject({ failureCode: null, plannedRepairs: [], repairedObjects: [] });
    expect(state.committed).toEqual([]);
  });

  it('prints a sanitized dry-run plan including classifications and blocked objects', async () => {
    const { dependencies } = fixture(['rule.procedure_codes']);
    const output = formatRemediationReport(await runLiveDemoRemediation(dependencies));
    expect(output).toContain('MODE=dry-run');
    expect(output).toContain('EXPECTED_OBJECTS=48');
    expect(output).toContain('ALL_OBJECTS_CLASSIFIED=true');
    expect(output).toContain('SAFE_SCHEMA_REPAIRS=["rule.procedure_codes"]');
    expect(output).toContain(`BLOCKED_SCHEMA_OBJECTS=["${KNOWN_BLOCKED_RULE_VERSION_OBJECT}"]`);
    expect(output).toContain('WRITES_EXECUTED=false');
    expect(output).not.toContain('ALTER TABLE');
  });

  it('preserves sanitized connection failure metadata', async () => {
    const { dependencies } = fixture();
    dependencies.ensureConnected = async () => {
      throw Object.assign(new Error('postgresql://user:password@secret/prod'), { code: 'P1001' });
    };
    const output = formatRemediationReport(
      await runLiveDemoRemediation(dependencies, { apply: true }),
    );
    expect(output).toContain('FAIL_STAGE=DATABASE_CONNECTION');
    expect(output).toContain('SAFE_ERROR_CODE=P1001');
    expect(output).not.toContain('postgresql://');
    expect(output).not.toContain('password');
  });
});

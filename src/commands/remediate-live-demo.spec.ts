import { RCM_SEED_PREREQUISITES } from './rcm-seed-required-schema';
import {
  formatRemediationReport,
  runLiveDemoRemediation,
  executeLiveAuroraSchemaRepairs,
  type RemediationDependencies,
} from './remediate-live-demo';
import {
  AUTHORITATIVE_SCHEMA_SHA256,
  KNOWN_BLOCKED_RULE_VERSION_OBJECT,
  LIVE_AURORA_COLUMN_OBJECTS,
  LIVE_AURORA_OBJECT_COUNT,
  LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT,
  compileLiveAuroraRepairStatements,
  type DriftObjectResult,
  type LiveAuroraDriftReport,
} from './live-aurora-drift';
import { APPEAL_DRAFT_CONVERSION_DDL, ddlHash, repairDefinitionFor } from './live-demo-schema';
import { RCM_SCHEMA_CONTRACTS } from './rcm-seed-schema';
import { PROVENANCE_UUID_GUARD_DDL, PROVENANCE_UUID_MIGRATION } from './provenance-uuid-repair';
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
  const rcm = RCM_SCHEMA_CONTRACTS.find((entry) => entry.object === object);
  return {
    object,
    kind: rcm?.kind ?? (object === MEASURED_MINUTES_OBJECT
      ? 'generated_column'
      : object.startsWith('unique:') ? 'unique_index' : 'column'),
    classification,
    sourceMigration: rcm?.sourceMigration ?? definition?.sourceMigration ?? unique?.sourceMigration ?? '0_squashed_baseline',
    repairDdlHash: rcm ? ddlHash(rcm.statements.join(';\n')) : definition ? ddlHash(definition.ddl) : null,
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
    ...RCM_SCHEMA_CONTRACTS.map((c) => c.object),
    ...RCM_SEED_PREREQUISITES.map((c) => c.object),
  ];
  return {
    expectedObjectCount: LIVE_AURORA_OBJECT_COUNT,
    classifiedObjectCount: LIVE_AURORA_OBJECT_COUNT,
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
      objectCount: LIVE_AURORA_OBJECT_COUNT,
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
  it.each(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind !== 'storage').map((c) => [c.object]))('classifies %s in dry-run without any writes', async (object) => {
    const { dependencies } = fixture([object]);
    const report = await runLiveDemoRemediation(dependencies);
    expect(report.failureCode).toBeNull();
    expect(report.plannedRepairs).toContain(object);
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });

  it.each(RCM_SCHEMA_CONTRACTS.map((c) => [c.object]))('blocks all remediation when %s is unsafe', async (object) => {
    const { dependencies, state } = fixture(['rule.procedure_codes']);
    state.currentSchema = schema(['rule.procedure_codes'], { unexpectedUnsafe: [object] });
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBe('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });

  it('validates every DDL hash before the first statement executes', async () => {
    const tx = { $executeRaw: jest.fn() };
    const repairs = RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'enum').map((c) => result(c.object, 'MISSING_SAFE_ADDITIVE'));
    repairs[1].repairDdlHash = 'tampered';
    await expect(executeLiveAuroraSchemaRepairs(tx as never, repairs)).rejects.toThrow('hash');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('propagates DDL failure immediately so the enclosing transaction rolls back', async () => {
    const tx = { $executeRaw: jest.fn().mockRejectedValueOnce(new Error('injected DDL failure')) };
    const repairs = RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'enum').map((c) => result(c.object, 'MISSING_SAFE_ADDITIVE'));
    await expect(executeLiveAuroraSchemaRepairs(tx as never, repairs)).rejects.toThrow('injected DDL failure');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate or omitted classifications even when reported counts claim completeness', async () => {
    const { dependencies, state } = fixture();
    state.currentSchema.objects[state.currentSchema.objects.length - 1] = state.currentSchema.objects[0];
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBe('SCHEMA_AUDIT_FAILED');
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });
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
    expect(output).toContain(`EXPECTED_OBJECTS=${LIVE_AURORA_OBJECT_COUNT}`);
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

describe('canonical appeal conversion DDL execution', () => {
  const conversion = (): DriftObjectResult => ({ ...result('appeal.appeal_draft', 'MISMATCHED_SAFE_REPAIR'), repairDdlHash: ddlHash(APPEAL_DRAFT_CONVERSION_DDL) });
  it('executes the exact migration ALTER once with no normalization UPDATE', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };
    const guard = { ...result('storage:appeal.appeal_draft', 'MISMATCHED_SAFE_REPAIR'), providedBy: 'appeal.appeal_draft' };
    await executeLiveAuroraSchemaRepairs(tx as never, [conversion(), guard]);
    expect(tx.$executeRaw.mock.calls.map((args: unknown[]) => (args[0] as { sql: string }).sql)).toEqual(['SET LOCAL search_path = public', APPEAL_DRAFT_CONVERSION_DDL]);
  });
  it.each(['hash', 'source', 'unsafe', 'supplier'])('validates the whole DDL batch before writes: %s', async (failure) => {
    const tx = { $executeRaw: jest.fn() };
    const repair = conversion();
    if (failure === 'hash') repair.repairDdlHash = 'tampered';
    if (failure === 'source') repair.sourceMigration = '0_squashed_baseline';
    if (failure === 'unsafe') repair.classification = 'UNSAFE_REQUIRES_DATA_ACTION';
    const repairs = failure === 'supplier' ? [{ ...result('storage:appeal.appeal_draft', 'MISMATCHED_SAFE_REPAIR'), providedBy: 'appeal.appeal_draft' }] : [result('patient.full_name', 'MISSING_SAFE_ADDITIVE'), repair];
    await expect(executeLiveAuroraSchemaRepairs(tx as never, repairs)).rejects.toThrow();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
  it('propagates conversion DDL errors for transaction rollback', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('cast failed')) };
    await expect(executeLiveAuroraSchemaRepairs(tx as never, [conversion()])).rejects.toThrow('cast failed');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });
});

describe('actual compiled provenance DDL dispatch inside the outer transaction', () => {
  it('propagates a dependent FK failure after conversion/index and never commits or continues to later RLS DDL', async () => {
    const conversion = { ...result('provenance.model_invocation_id', 'MISMATCHED_SAFE_REPAIR'),
      sourceMigration: PROVENANCE_UUID_MIGRATION, repairDdlHash: ddlHash(PROVENANCE_UUID_GUARD_DDL) };
    const repairs = [conversion,
      result('index:provenance.provenance_model_invocation_id_idx', 'MISSING_SAFE_ADDITIVE'),
      result('fk:provenance.provenance_model_invocation_id_fkey', 'MISSING_SAFE_ADDITIVE'),
      result('security:provenance.tenant_isolation', 'MISSING_SAFE_ADDITIVE')];
    const compiled = compileLiveAuroraRepairStatements(repairs);
    const failedAt = compiled.findIndex((sql) => sql.includes('ADD CONSTRAINT "provenance_model_invocation_id_fkey"'));
    const commands: string[] = [];
    const tx = { $executeRaw: jest.fn(async (query: { sql: string }) => {
      commands.push(query.sql);
      if (query.sql === compiled[failedAt]) throw new Error('dependent FK rejected');
      return 0;
    }) };
    await expect(executeLiveAuroraSchemaRepairs(tx as never, repairs)).rejects.toThrow('dependent FK rejected');
    expect(commands).toEqual(['SET LOCAL search_path = public', ...compiled.slice(0, failedAt + 1)]);
    expect(commands).toContain(PROVENANCE_UUID_GUARD_DDL);
    expect(commands.some((sql) => /^\s*(?:BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.test(sql))).toBe(false);
    expect(commands.some((sql) => sql.includes('ENABLE ROW LEVEL SECURITY'))).toBe(false);
    // Actual rollback of this later-failure case is covered by the opt-in real
    // PostgreSQL suite, not claimed from this SQL-dispatch mock.
  });
});

describe('task 64 proven repairs with one known blocked key', () => {
  const security = RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'security').map((c) => c.object);
  it('permits all eight proven RLS additions plus safe provenance dependencies while leaving rule_version blocked', async () => {
    const repairs = [...security, 'provenance.model_invocation_id', 'index:provenance.provenance_model_invocation_id_idx', 'fk:provenance.provenance_model_invocation_id_fkey'];
    const { dependencies } = fixture(repairs);
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBeNull();
    expect(report.blockedObjects).toEqual([KNOWN_BLOCKED_RULE_VERSION_OBJECT]);
    expect(report.repairedObjects).toEqual(['provenance.model_invocation_id', 'index:provenance.provenance_model_invocation_id_idx', 'fk:provenance.provenance_model_invocation_id_fkey', ...security]);
  });
  it('never skips the three provenance blockers to apply otherwise safe RLS repairs', async () => {
    const { dependencies, state } = fixture(security);
    state.currentSchema = schema(security, { unexpectedUnsafe: ['provenance.model_invocation_id',
      'index:provenance.provenance_model_invocation_id_idx', 'fk:provenance.provenance_model_invocation_id_fkey'] });
    const report = await runLiveDemoRemediation(dependencies, { apply: true });
    expect(report.failureCode).toBe('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
    expect(dependencies.applyTransaction).not.toHaveBeenCalled();
  });
});

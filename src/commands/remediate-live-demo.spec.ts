import {
  formatRemediationReport,
  runLiveDemoRemediation,
  type RemediationDependencies,
} from './remediate-live-demo';
import {
  AUTH_HISTORY_INDEXES,
  classifyLiveDemoSchema,
  type PhysicalSchemaContract,
  type RepairPlanItem,
  type SchemaColumnRow,
} from './live-demo-schema';

function column(table: string, name: string): SchemaColumnRow {
  if (table === 'rule' && name === 'procedure_codes') {
    return {
      table_name: table,
      column_name: name,
      data_type: 'ARRAY',
      udt_name: '_text',
      is_nullable: 'NO',
      column_default: "'{}'::text[]",
    };
  }
  if (table === 'authorization_request' && name === 'necessity_narrative') {
    return {
      table_name: table,
      column_name: name,
      data_type: 'text',
      udt_name: 'text',
      is_nullable: 'NO',
      column_default: "''::text",
    };
  }
  return {
    table_name: table,
    column_name: name,
    data_type: 'text',
    udt_name: 'text',
    is_nullable: 'YES',
    column_default: null,
  };
}

function fixture() {
  const expected: PhysicalSchemaContract = {
    tables: ['rule', 'authorization_request', 'case'],
    columns: [
      { table: 'rule', column: 'id' },
      { table: 'rule', column: 'procedure_codes' },
      { table: 'authorization_request', column: 'id' },
      { table: 'authorization_request', column: 'necessity_narrative' },
      { table: 'case', column: 'id' },
    ],
    indexes: [],
    constraints: [
      { table: 'rule', type: 'PRIMARY KEY' },
      { table: 'authorization_request', type: 'PRIMARY KEY' },
      { table: 'case', type: 'PRIMARY KEY' },
    ],
    enums: [],
    notRuntimeRequired: ['DictCpt', 'PreauthOperation'],
  };
  const state = {
    columns: expected.columns.map((entry) => column(entry.table, entry.column)),
    indexes: expected.indexes.map((entry) => ({
      tablename: entry.table,
      indexname: entry.name,
    })),
    constraints: expected.constraints.map((entry) => ({
      table_name: entry.table,
      constraint_type: entry.type,
    })),
    enums: expected.enums.map((name) => ({ type_name: name })),
    repairs: [] as string[],
    applyCalls: [] as boolean[],
    dataApplyCalls: [] as boolean[],
  };
  const dependencies: RemediationDependencies = {
    schemaContract: () => expected,
    ensureConnected: jest.fn(async () => true),
    readColumns: jest.fn(async () => state.columns),
    readIndexes: jest.fn(async () => state.indexes),
    readConstraints: jest.fn(async () => state.constraints),
    readEnums: jest.fn(async () => state.enums),
    applyRepairs: jest.fn(async (repairs: RepairPlanItem[]) => {
      for (const repair of repairs) {
        state.repairs.push(repair.object);
        const [table, name] = repair.object.split('.');
        if (!state.columns.some((row) => row.table_name === table && row.column_name === name)) {
          state.columns.push(column(table, name));
        }
      }
    }),
    bootstrapData: jest.fn(async (apply: boolean) => {
      state.dataApplyCalls.push(apply);
      return {
        mode: apply ? 'apply' as const : 'dry-run' as const,
        requiredCount: 22,
        existingCount: 22,
        missingBefore: [],
        appliedItems: [],
        missingAfter: [],
        unsafeItems: [],
        complete: true,
      };
    }),
    bootstrapRules: jest.fn(async (apply: boolean) => {
      state.applyCalls.push(apply);
      return {
        mode: apply ? 'apply' as const : 'dry-run' as const,
        tenantId: '00000000-0000-4000-8000-000000000001',
        definitions: 2,
        rulesCreated: apply ? 2 : 0,
        versionsCreated: apply ? 2 : 0,
        items: [],
      };
    }),
    verifyRules: jest.fn(async () => ({
      canonicalRuleCount: 2,
      canonicalVersionCount: 2,
      executableRuleCount: 2,
      tenantRuleCount: 2,
      tenantVersionCount: 2,
    })),
    hydrateRules: jest.fn(async () => ({
      hydrated: true,
      executableRuleCount: 2,
      versionCount: 2,
      brvrCount: 3,
    })),
    runE2e: jest.fn(async () => undefined),
  };
  return { expected, state, dependencies };
}

describe('live demo schema audit', () => {
  it('maps every required Prisma scalar field and identifies only procedure_codes as repairable', () => {
    const { expected, state } = fixture();
    const columns = state.columns.filter(
      (row) => !(row.table_name === 'rule' && row.column_name === 'procedure_codes'),
    );
    const audit = classifyLiveDemoSchema(
      expected,
      columns,
      state.indexes,
      state.constraints,
      state.enums,
    );

    expect(expected.tables).toContain('rule');
    expect(expected.tables).toContain('authorization_request');
    expect(expected.notRuntimeRequired).toContain('DictCpt');
    expect(audit).toMatchObject({
      missingRequiredObjects: ['rule.procedure_codes'],
      safeRepairs: [expect.objectContaining({ object: 'rule.procedure_codes' })],
      unsafeRepairs: [],
      mismatchedRequiredObjects: [],
      complete: false,
    });
  });

  it('fails closed when procedure_codes exists with an ambiguous shape', () => {
    const { expected, state } = fixture();
    const row = state.columns.find(
      (candidate) => candidate.table_name === 'rule' && candidate.column_name === 'procedure_codes',
    )!;
    row.is_nullable = 'YES';

    const audit = classifyLiveDemoSchema(
      expected,
      state.columns,
      state.indexes,
      state.constraints,
      state.enums,
    );
    expect(audit.mismatchedRequiredObjects).toEqual(['rule.procedure_codes']);
    expect(audit.safeRepairs).toEqual([]);
  });
});

describe('runLiveDemoRemediation', () => {
  it('defaults to dry-run and performs no schema or bootstrap writes', async () => {
    const { dependencies, state } = fixture();
    const report = await runLiveDemoRemediation(dependencies);

    expect(report).toMatchObject({ mode: 'dry-run', schemaRepairApplied: false, failureCode: null });
    expect(state.repairs).toEqual([]);
    expect(state.dataApplyCalls).toEqual([false]);
    expect(state.applyCalls).toEqual([false]);
    expect(dependencies.verifyRules).not.toHaveBeenCalled();
    expect(dependencies.runE2e).not.toHaveBeenCalled();
  });

  it('repairs only a proven-missing procedure_codes column and post-checks it', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(row.table_name === 'rule' && row.column_name === 'procedure_codes'),
    );

    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(report).toMatchObject({
      schemaRepairApplied: true,
      repairedObjects: ['rule.procedure_codes'],
      failureCode: null,
      schemaAfter: { complete: true },
      ruleVerification: { canonicalRuleCount: 2, canonicalVersionCount: 2 },
      hydration: { hydrated: true, executableRuleCount: 2, versionCount: 2, brvrCount: 3 },
    });
    expect(state.repairs).toEqual(['rule.procedure_codes']);
    expect(state.dataApplyCalls).toEqual([false, true]);
    expect(state.applyCalls).toEqual([true]);
  });

  it('applies multiple preflighted additive repairs together', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(
        (row.table_name === 'rule' && row.column_name === 'procedure_codes') ||
        (row.table_name === 'authorization_request' && row.column_name === 'necessity_narrative')
      ),
    );

    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(dependencies.applyRepairs).toHaveBeenCalledTimes(1);
    expect(state.repairs).toEqual([
      'authorization_request.necessity_narrative',
      'rule.procedure_codes',
    ]);
    expect(report).toMatchObject({
      schemaRepairApplied: true,
      schemaAfter: { complete: true },
      failureCode: null,
    });
  });

  it('is safe to rerun after the repair already exists', async () => {
    const { dependencies, state } = fixture();
    const first = await runLiveDemoRemediation(dependencies, { apply: true });
    const second = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(first.failureCode).toBeNull();
    expect(second).toMatchObject({ schemaRepairApplied: false, failureCode: null });
    expect(state.repairs).toEqual([]);
    expect(state.applyCalls).toEqual([true, true]);
  });

  it('prints concise classifications and canonical repair provenance', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(row.table_name === 'rule' && row.column_name === 'procedure_codes'),
    );

    const output = formatRemediationReport(await runLiveDemoRemediation(dependencies));

    expect(output).toContain('MISSING_REQUIRED_OBJECTS=["rule.procedure_codes"]');
    expect(output).toContain('SAFE_REPAIRS=["rule.procedure_codes"]');
    expect(output).toContain('UNSAFE_REPAIRS=[]');
    expect(output).toContain('OBJECT=rule.procedure_codes');
    expect(output).toContain(
      'SOURCE_MIGRATION=prisma/migrations/20260825_group_k_preauth_p0/migration.sql',
    );
    expect(output).toMatch(/DDL_HASH=[a-f0-9]{64}/);
    expect(output).not.toContain('ALTER TABLE');
  });

  it('prevents all writes when a safe repair and an unsafe object coexist', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(
        (row.table_name === 'case' && row.column_name === 'id') ||
        (row.table_name === 'rule' && row.column_name === 'procedure_codes')
      ),
    );

    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(report.failureCode).toBe('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
    expect(state.repairs).toEqual([]);
    expect(dependencies.applyRepairs).not.toHaveBeenCalled();
    expect(dependencies.bootstrapRules).not.toHaveBeenCalled();
  });

  it('prevents schema and data writes when demo data preflight finds an identity conflict', async () => {
    const { dependencies } = fixture();
    dependencies.bootstrapData = jest.fn(async () => ({
      mode: 'dry-run' as const,
      requiredCount: 22,
      existingCount: 21,
      missingBefore: ['app_user:reviewer'],
      appliedItems: [],
      missingAfter: ['app_user:reviewer'],
      unsafeItems: ['app_user:reviewer:identity_conflict'],
      complete: false,
    }));

    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(report.failureCode).toBe('DEMO_DATA_UNSAFE');
    expect(dependencies.applyRepairs).not.toHaveBeenCalled();
    expect(dependencies.bootstrapData).toHaveBeenCalledTimes(1);
    expect(dependencies.bootstrapRules).not.toHaveBeenCalled();
  });

  it('continues from a successful schema repair through bootstrap, hydration, and E2E', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(row.table_name === 'rule' && row.column_name === 'procedure_codes'),
    );

    const report = await runLiveDemoRemediation(dependencies, {
      apply: true,
      runE2e: true,
    });

    expect(report).toMatchObject({
      schemaRepairApplied: true,
      repairedObjects: ['rule.procedure_codes'],
      e2eSucceeded: true,
      failureCode: null,
    });
    expect((dependencies.applyRepairs as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dependencies.bootstrapData as jest.Mock).mock.invocationCallOrder[1],
    );
    expect((dependencies.bootstrapData as jest.Mock).mock.invocationCallOrder[1]).toBeLessThan(
      (dependencies.bootstrapRules as jest.Mock).mock.invocationCallOrder[0],
    );
    expect((dependencies.bootstrapRules as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dependencies.hydrateRules as jest.Mock).mock.invocationCallOrder[0],
    );
    expect((dependencies.hydrateRules as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dependencies.runE2e as jest.Mock).mock.invocationCallOrder[0],
    );
  });

  it('applies safe partial history column and index repairs before continuing', async () => {
    const { dependencies, expected, state } = fixture();
    const historyIndex = AUTH_HISTORY_INDEXES[1];
    expected.tables.splice(0, expected.tables.length, 'authorization_request_history');
    expected.columns.splice(0, expected.columns.length,
      { table: 'authorization_request_history', column: 'id' },
      { table: 'authorization_request_history', column: 'correlation_id' },
    );
    expected.indexes.splice(0, expected.indexes.length, {
      table: 'authorization_request_history',
      name: historyIndex,
    });
    expected.constraints.splice(0, expected.constraints.length);
    state.columns = [
      {
        table_name: 'authorization_request_history',
        column_name: 'id',
        data_type: 'uuid',
        udt_name: 'uuid',
        is_nullable: 'NO',
        column_default: null,
      },
    ];
    state.indexes = [];
    dependencies.applyRepairs = jest.fn(async (repairs: RepairPlanItem[]) => {
      state.repairs.push(...repairs.map((repair) => repair.object));
      state.columns.push({
        table_name: 'authorization_request_history',
        column_name: 'correlation_id',
        data_type: 'character varying',
        udt_name: 'varchar',
        is_nullable: 'YES',
        column_default: null,
        character_maximum_length: 64,
      });
      state.indexes.push({
        tablename: 'authorization_request_history',
        indexname: historyIndex,
      });
    });

    const report = await runLiveDemoRemediation(dependencies, {
      apply: true,
      runE2e: true,
    });

    expect(report.failureCode).toBeNull();
    expect(report.schemaAfter?.complete).toBe(true);
    expect(report.e2eSucceeded).toBe(true);
    expect(state.repairs).toEqual([
      'authorization_request_history.correlation_id',
      `index:authorization_request_history.${historyIndex}`,
    ]);
  });

  it('runs E2E only after apply verification and hydration pass', async () => {
    const { dependencies } = fixture();
    const report = await runLiveDemoRemediation(dependencies, { apply: true, runE2e: true });

    expect(report).toMatchObject({ e2eRequested: true, e2eSucceeded: true, failureCode: null });
    expect(dependencies.runE2e).toHaveBeenCalledTimes(1);
    expect((dependencies.bootstrapRules as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dependencies.hydrateRules as jest.Mock).mock.invocationCallOrder[0],
    );
    expect((dependencies.hydrateRules as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dependencies.runE2e as jest.Mock).mock.invocationCallOrder[0],
    );
  });

  it('preserves the sanitized readiness failure stage', async () => {
    const { dependencies } = fixture();
    dependencies.runE2e = async () => {
      throw Object.assign(new Error('Readiness deadline exceeded'), {
        code: 'READINESS_BLOCKED',
      });
    };

    const report = await runLiveDemoRemediation(dependencies, {
      apply: true,
      runE2e: true,
    });
    expect(report).toMatchObject({
      e2eSucceeded: false,
      failureCode: 'READINESS_BLOCKED',
    });
  });

  it('does not print raw database errors or secret-looking values', async () => {
    const { dependencies } = fixture();
    dependencies.ensureConnected = async () => {
      const error = new Error(
        'postgresql://user:password@secret.internal/prod DATABASE_URL=secret patient=Jane Doe',
      );
      Object.assign(error, { code: 'P1001' });
      throw error;
    };

    const output = formatRemediationReport(await runLiveDemoRemediation(dependencies, { apply: true }));
    expect(output).toContain('FAIL_STAGE=DATABASE_CONNECTION');
    expect(output).toContain('SAFE_ERROR_CODE=P1001');
    expect(output).not.toContain('postgresql://');
    expect(output).not.toContain('password');
    expect(output).not.toContain('secret.internal');
    expect(output).not.toContain('DATABASE_URL=secret');
    expect(output).not.toContain('Jane Doe');
  });
});

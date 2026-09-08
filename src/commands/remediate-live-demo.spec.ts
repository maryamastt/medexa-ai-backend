import {
  buildExpectedSchema,
  classifySchemaAudit,
  formatRemediationReport,
  runLiveDemoRemediation,
  type RemediationDependencies,
  type SchemaColumnRow,
} from './remediate-live-demo';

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
  const expected = buildExpectedSchema();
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
    enums: expected.enums.map((entry) => ({ type_name: entry.name })),
    repairs: 0,
    applyCalls: [] as boolean[],
  };
  const dependencies: RemediationDependencies = {
    ensureConnected: jest.fn(async () => true),
    readColumns: jest.fn(async () => state.columns),
    readIndexes: jest.fn(async () => state.indexes),
    readConstraints: jest.fn(async () => state.constraints),
    readEnums: jest.fn(async () => state.enums),
    repairProcedureCodes: jest.fn(async () => {
      state.repairs += 1;
      if (!state.columns.some((row) => row.table_name === 'rule' && row.column_name === 'procedure_codes')) {
        state.columns.push(column('rule', 'procedure_codes'));
      }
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
    const audit = classifySchemaAudit(
      expected,
      columns,
      state.indexes,
      state.constraints,
      state.enums,
    );

    expect(expected.tables).toContain('rule');
    expect(expected.tables).toContain('authorization_request');
    expect(expected.tables).toContain('denial_case');
    expect(audit).toMatchObject({
      missingTables: [],
      missingColumns: ['rule.procedure_codes'],
      missingConstraints: [],
      repairableObjects: ['rule.procedure_codes'],
      mismatchedObjects: [],
      complete: false,
    });
  });

  it('fails closed when procedure_codes exists with an ambiguous shape', () => {
    const { expected, state } = fixture();
    const row = state.columns.find(
      (candidate) => candidate.table_name === 'rule' && candidate.column_name === 'procedure_codes',
    )!;
    row.is_nullable = 'YES';

    const audit = classifySchemaAudit(
      expected,
      state.columns,
      state.indexes,
      state.constraints,
      state.enums,
    );
    expect(audit.mismatchedObjects).toEqual(['rule.procedure_codes']);
    expect(audit.repairableObjects).toEqual([]);
  });
});

describe('runLiveDemoRemediation', () => {
  it('defaults to dry-run and performs no schema or bootstrap writes', async () => {
    const { dependencies, state } = fixture();
    const report = await runLiveDemoRemediation(dependencies);

    expect(report).toMatchObject({ mode: 'dry-run', schemaRepairApplied: false, failureCode: null });
    expect(state.repairs).toBe(0);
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
    expect(state.repairs).toBe(1);
    expect(state.applyCalls).toEqual([true]);
  });

  it('is safe to rerun after the repair already exists', async () => {
    const { dependencies, state } = fixture();
    const first = await runLiveDemoRemediation(dependencies, { apply: true });
    const second = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(first.failureCode).toBeNull();
    expect(second).toMatchObject({ schemaRepairApplied: false, failureCode: null });
    expect(state.repairs).toBe(0);
    expect(state.applyCalls).toEqual([true, true]);
  });

  it('refuses apply when any other required schema object is missing', async () => {
    const { dependencies, state } = fixture();
    state.columns = state.columns.filter(
      (row) => !(row.table_name === 'case' && row.column_name === 'id'),
    );

    const report = await runLiveDemoRemediation(dependencies, { apply: true });

    expect(report.failureCode).toBe('SCHEMA_OBJECT_AMBIGUOUS');
    expect(state.repairs).toBe(0);
    expect(dependencies.bootstrapRules).not.toHaveBeenCalled();
  });

  it('runs E2E only after apply verification and hydration pass', async () => {
    const { dependencies } = fixture();
    const report = await runLiveDemoRemediation(dependencies, { apply: true, runE2e: true });

    expect(report).toMatchObject({ e2eRequested: true, e2eSucceeded: true, failureCode: null });
    expect(dependencies.runE2e).toHaveBeenCalledTimes(1);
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
      const error = new Error('postgresql://user:password@secret.internal/prod DATABASE_URL=secret');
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
  });
});

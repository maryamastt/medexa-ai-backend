import {
  buildMigrationAudit,
  formatInspectionReport,
  inspectMigrationStatus,
  TARGET_MIGRATION,
  type MigrationInspectionDependencies,
  type MigrationRecord,
} from './inspect-migration-status';

function record(
  migrationName: string,
  state: 'applied' | 'failed' | 'rolled-back',
): MigrationRecord {
  const startedAt = new Date('2026-09-07T12:00:00.000Z');
  return {
    migration_name: migrationName,
    started_at: startedAt,
    finished_at: state === 'applied' ? new Date('2026-09-07T12:00:01.000Z') : null,
    rolled_back_at: state === 'rolled-back' ? new Date('2026-09-07T12:00:02.000Z') : null,
    applied_steps_count: state === 'applied' ? 1 : 0,
  };
}

function dependencies(
  overrides: Partial<MigrationInspectionDependencies> = {},
): MigrationInspectionDependencies {
  return {
    migrationDirectoryExists: async () => true,
    readMigrationDirectories: async () => [TARGET_MIGRATION],
    ensureConnected: async () => true,
    queryMigrationHistoryTableExists: async () => true,
    queryMigrationHistorySelectAllowed: async () => true,
    queryMigrationHistory: async () => [record(TARGET_MIGRATION, 'applied')],
    queryRuleProcedureCodesExists: async () => true,
    ...overrides,
  };
}

describe('buildMigrationAudit', () => {
  it('reports an in-sync migration history', () => {
    const audit = buildMigrationAudit(
      ['20260901120000_first', '20260902120000_second'],
      [
        record('20260901120000_first', 'applied'),
        record('20260902120000_second', 'applied'),
      ],
    );

    expect(audit.status).toBe('in_sync');
    expect(audit.summary).toEqual({
      repositoryMigrations: 2,
      databaseRecords: 2,
      applied: 2,
      pending: 0,
      failed: 0,
      rolledBack: 0,
      databaseOnly: 0,
    });
  });

  it('separates pending, failed, rolled-back, and database-only migrations', () => {
    const audit = buildMigrationAudit(
      [
        '20260901120000_applied',
        '20260902120000_pending',
        '20260903120000_failed',
        '20260904120000_rolled_back',
      ],
      [
        record('20260901120000_applied', 'applied'),
        record('20260903120000_failed', 'failed'),
        record('20260904120000_rolled_back', 'rolled-back'),
        record('20260831120000_database_only', 'applied'),
      ],
    );

    expect(audit.status).toBe('attention_required');
    expect(audit.appliedMigrations).toEqual(['20260901120000_applied']);
    expect(audit.pendingMigrations).toEqual(['20260902120000_pending']);
    expect(audit.failedMigrations).toHaveLength(1);
    expect(audit.rolledBackMigrations).toHaveLength(1);
    expect(audit.databaseOnlyMigrations).toEqual(['20260831120000_database_only']);
  });

  it('treats a successfully reapplied rolled-back migration as applied', () => {
    const name = '20260901120000_reapplied';
    const audit = buildMigrationAudit(
      [name],
      [record(name, 'rolled-back'), record(name, 'applied')],
    );

    expect(audit.appliedMigrations).toEqual([name]);
    expect(audit.pendingMigrations).toEqual([]);
    expect(audit.rolledBackMigrations).toHaveLength(1);
  });
});

describe('inspectMigrationStatus', () => {
  const migrationsPath = '/app/prisma/migrations';

  it('reports MIGRATION_FILES_UNAVAILABLE when the migration directory is missing', async () => {
    const ensureConnected = jest.fn(async () => true);
    const report = await inspectMigrationStatus(
      dependencies({
        migrationDirectoryExists: async () => false,
        ensureConnected,
      }),
      migrationsPath,
    );

    expect(report.failStage).toBe('MIGRATION_FILES_UNAVAILABLE');
    expect(report.migrationFiles).toMatchObject({
      resolvedDirectoryPath: migrationsPath,
      directoryExists: false,
      migrationDirectoryCount: 0,
      targetDirectoryExists: false,
    });
    expect(ensureConnected).not.toHaveBeenCalled();
  });

  it('reports DATABASE_CONNECTION when Prisma cannot connect', async () => {
    const report = await inspectMigrationStatus(
      dependencies({ ensureConnected: async () => false }),
      migrationsPath,
    );

    expect(report.failStage).toBe('DATABASE_CONNECTION');
    expect(report.migrationFiles.targetDirectoryExists).toBe(true);
    expect(report.database).toEqual({
      prismaConnectionEstablished: false,
      migrationHistoryTableExists: false,
      migrationHistorySelectAllowed: false,
      migrationHistoryQuerySucceeded: false,
      migrationHistoryRowCount: 0,
      ruleProcedureCodesProbeSucceeded: false,
      ruleProcedureCodesExists: false,
    });
  });

  it('reports MIGRATION_HISTORY_TABLE_MISSING and still probes procedure_codes', async () => {
    const queryMigrationHistorySelectAllowed = jest.fn(async () => true);
    const queryMigrationHistory = jest.fn(async () => [record(TARGET_MIGRATION, 'applied')]);
    const report = await inspectMigrationStatus(
      dependencies({
        queryMigrationHistoryTableExists: async () => false,
        queryMigrationHistorySelectAllowed,
        queryMigrationHistory,
        queryRuleProcedureCodesExists: async () => false,
      }),
      migrationsPath,
    );
    const output = formatInspectionReport(report);

    expect(report.failStage).toBe('MIGRATION_HISTORY_TABLE_MISSING');
    expect(report.database.migrationHistoryTableExists).toBe(false);
    expect(report.database.ruleProcedureCodesProbeSucceeded).toBe(true);
    expect(report.database.ruleProcedureCodesExists).toBe(false);
    expect(queryMigrationHistorySelectAllowed).not.toHaveBeenCalled();
    expect(queryMigrationHistory).not.toHaveBeenCalled();
    expect(output).toContain('MIGRATION_HISTORY_TABLE_EXISTS=false');
    expect(output).toContain('RULE_PROCEDURE_CODES_EXISTS=false');
  });

  it('reports MIGRATION_HISTORY_PERMISSION when SELECT is denied', async () => {
    const queryMigrationHistory = jest.fn(async () => [record(TARGET_MIGRATION, 'applied')]);
    const report = await inspectMigrationStatus(
      dependencies({
        queryMigrationHistorySelectAllowed: async () => false,
        queryMigrationHistory,
      }),
      migrationsPath,
    );

    expect(report.failStage).toBe('MIGRATION_HISTORY_PERMISSION');
    expect(report.database.migrationHistoryTableExists).toBe(true);
    expect(report.database.migrationHistorySelectAllowed).toBe(false);
    expect(report.database.ruleProcedureCodesExists).toBe(true);
    expect(queryMigrationHistory).not.toHaveBeenCalled();
  });

  it('reports MIGRATION_HISTORY_QUERY with only safe error metadata', async () => {
    const queryError = Object.assign(
      new Error(
        'DATABASE_URL=postgresql://db-user:password@private-db-host/medexa secret-arn-value',
      ),
      {
        code: 'P2010',
        meta: {
          driverAdapterError: {
            cause: {
              originalCode: '42P01',
              originalMessage: 'relation private-db-host does not exist; password=secret-value',
            },
          },
        },
      },
    );
    const report = await inspectMigrationStatus(
      dependencies({
        queryMigrationHistory: async () => Promise.reject(queryError),
      }),
      migrationsPath,
    );
    const output = formatInspectionReport(report);

    expect(report.failStage).toBe('MIGRATION_HISTORY_QUERY');
    expect(report.database.prismaConnectionEstablished).toBe(true);
    expect(report.database.migrationHistoryQuerySucceeded).toBe(false);
    expect(output).toContain('FAIL_STAGE=MIGRATION_HISTORY_QUERY');
    expect(output).toContain('SAFE_ERROR_CLASS=Error');
    expect(output).toContain('SAFE_ERROR_CODE=P2010');
    expect(output).toContain('SAFE_SQLSTATE=42P01');
    expect(output).not.toContain('postgresql://');
    expect(output).not.toContain('db-user');
    expect(output).not.toContain('password');
    expect(output).not.toContain('private-db-host');
    expect(output).not.toContain('secret-arn-value');
    expect(output).not.toContain('DATABASE_URL');
    expect(output).not.toContain('DB_HOST');
    expect(output).not.toContain('relation private-db-host');
    expect(output).not.toContain('secret-value');
  });

  it('reports an absent procedure_codes column independently of accessible history', async () => {
    const report = await inspectMigrationStatus(
      dependencies({ queryRuleProcedureCodesExists: async () => false }),
      migrationsPath,
    );

    expect(report.failStage).toBeNull();
    expect(report.database.migrationHistoryTableExists).toBe(true);
    expect(report.database.migrationHistorySelectAllowed).toBe(true);
    expect(report.database.migrationHistoryQuerySucceeded).toBe(true);
    expect(report.database.ruleProcedureCodesProbeSucceeded).toBe(true);
    expect(report.database.ruleProcedureCodesExists).toBe(false);
    expect(formatInspectionReport(report)).toContain('RULE_PROCEDURE_CODES_EXISTS=false');
  });

  it('reports accessible history, procedure_codes, and migration classification', async () => {
    const pending = '20260908120000_pending';
    const report = await inspectMigrationStatus(
      dependencies({
        readMigrationDirectories: async () => [TARGET_MIGRATION, pending],
      }),
      migrationsPath,
    );
    const output = formatInspectionReport(report);

    expect(report.failStage).toBeNull();
    expect(report.database).toEqual({
      prismaConnectionEstablished: true,
      migrationHistoryTableExists: true,
      migrationHistorySelectAllowed: true,
      migrationHistoryQuerySucceeded: true,
      migrationHistoryRowCount: 1,
      ruleProcedureCodesProbeSucceeded: true,
      ruleProcedureCodesExists: true,
    });
    expect(report.audit?.appliedMigrations).toEqual([TARGET_MIGRATION]);
    expect(report.audit?.pendingMigrations).toEqual([pending]);
    expect(output).toContain('FAIL_STAGE=NONE');
    expect(output).toContain('RULE_PROCEDURE_CODES_EXISTS=true');
    expect(output).toContain('MIGRATION_CLASSIFICATION=');
  });
});

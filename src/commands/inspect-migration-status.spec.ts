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
    queryMigrationHistory: async () => [record(TARGET_MIGRATION, 'applied')],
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
      migrationHistoryQuerySucceeded: false,
      migrationHistoryRowCount: 0,
    });
  });

  it('reports MIGRATION_HISTORY_QUERY with only safe error metadata', async () => {
    const queryError = Object.assign(
      new Error(
        'DATABASE_URL=postgresql://db-user:password@private-db-host/medexa secret-arn-value',
      ),
      { code: 'P2021' },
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
    expect(output).toContain('SAFE_ERROR_CODE=P2021');
    expect(output).not.toContain('postgresql://');
    expect(output).not.toContain('db-user');
    expect(output).not.toContain('password');
    expect(output).not.toContain('private-db-host');
    expect(output).not.toContain('secret-arn-value');
    expect(output).not.toContain('DATABASE_URL');
    expect(output).not.toContain('DB_HOST');
  });

  it('produces migration classification after a successful inspection', async () => {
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
      migrationHistoryQuerySucceeded: true,
      migrationHistoryRowCount: 1,
    });
    expect(report.audit?.appliedMigrations).toEqual([TARGET_MIGRATION]);
    expect(report.audit?.pendingMigrations).toEqual([pending]);
    expect(output).toContain('FAIL_STAGE=NONE');
    expect(output).toContain('MIGRATION_CLASSIFICATION=');
  });
});

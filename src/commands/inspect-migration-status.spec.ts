import {
  buildMigrationAudit,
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

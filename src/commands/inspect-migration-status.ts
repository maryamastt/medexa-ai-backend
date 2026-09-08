import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../infrastructure/prisma/prisma.service';

export interface MigrationRecord {
  migration_name: string;
  started_at: Date;
  finished_at: Date | null;
  rolled_back_at: Date | null;
  applied_steps_count: number;
}

export interface MigrationAttempt {
  migrationName: string;
  startedAt: Date;
  finishedAt: Date | null;
  rolledBackAt: Date | null;
  appliedStepsCount: number;
}

export interface MigrationAudit {
  status: 'in_sync' | 'attention_required';
  summary: {
    repositoryMigrations: number;
    databaseRecords: number;
    applied: number;
    pending: number;
    failed: number;
    rolledBack: number;
    databaseOnly: number;
  };
  appliedMigrations: string[];
  pendingMigrations: string[];
  failedMigrations: MigrationAttempt[];
  rolledBackMigrations: MigrationAttempt[];
  databaseOnlyMigrations: string[];
}

function toAttempt(record: MigrationRecord): MigrationAttempt {
  return {
    migrationName: record.migration_name,
    startedAt: record.started_at,
    finishedAt: record.finished_at,
    rolledBackAt: record.rolled_back_at,
    appliedStepsCount: record.applied_steps_count,
  };
}

export function buildMigrationAudit(
  repositoryMigrations: string[],
  databaseRecords: MigrationRecord[],
): MigrationAudit {
  const repositoryNames = [...new Set(repositoryMigrations)].sort();
  const repositoryNameSet = new Set(repositoryNames);
  const successfullyApplied = new Set(
    databaseRecords
      .filter((record) => record.finished_at !== null && record.rolled_back_at === null)
      .map((record) => record.migration_name),
  );
  const attempted = new Set(databaseRecords.map((record) => record.migration_name));

  const appliedMigrations = repositoryNames.filter((name) => successfullyApplied.has(name));
  const pendingMigrations = repositoryNames.filter((name) => !attempted.has(name));
  const failedMigrations = databaseRecords
    .filter((record) => record.finished_at === null && record.rolled_back_at === null)
    .map(toAttempt);
  const rolledBackMigrations = databaseRecords
    .filter((record) => record.rolled_back_at !== null)
    .map(toAttempt);
  const databaseOnlyMigrations = [
    ...new Set(
      databaseRecords
        .map((record) => record.migration_name)
        .filter((name) => !repositoryNameSet.has(name)),
    ),
  ].sort();

  const attentionRequired =
    pendingMigrations.length > 0 ||
    failedMigrations.length > 0 ||
    rolledBackMigrations.length > 0 ||
    databaseOnlyMigrations.length > 0;

  return {
    status: attentionRequired ? 'attention_required' : 'in_sync',
    summary: {
      repositoryMigrations: repositoryNames.length,
      databaseRecords: databaseRecords.length,
      applied: appliedMigrations.length,
      pending: pendingMigrations.length,
      failed: failedMigrations.length,
      rolledBack: rolledBackMigrations.length,
      databaseOnly: databaseOnlyMigrations.length,
    },
    appliedMigrations,
    pendingMigrations,
    failedMigrations,
    rolledBackMigrations,
    databaseOnlyMigrations,
  };
}

export async function readRepositoryMigrations(migrationsPath: string): Promise<string[]> {
  const entries = await readdir(migrationsPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function readDatabaseMigrations(prisma: PrismaService): Promise<MigrationRecord[]> {
  return prisma.raw.$queryRaw<MigrationRecord[]>(Prisma.sql`
    SELECT
      migration_name,
      started_at,
      finished_at,
      rolled_back_at,
      applied_steps_count
    FROM "_prisma_migrations"
    ORDER BY started_at ASC, migration_name ASC
  `);
}

async function main(): Promise<void> {
  // Prisma connection errors can include connection details. Keep command output
  // limited to the credential-free audit report and fixed operational errors.
  Logger.overrideLogger(false);

  const prisma = new PrismaService(new ConfigService());
  try {
    if (!(await prisma.ensureConnected())) {
      throw new Error('DATABASE_CONNECTION_UNAVAILABLE');
    }

    const migrationsPath = join(process.cwd(), 'prisma', 'migrations');
    const [repositoryMigrations, databaseRecords] = await Promise.all([
      readRepositoryMigrations(migrationsPath),
      readDatabaseMigrations(prisma),
    ]);
    const audit = buildMigrationAudit(repositoryMigrations, databaseRecords);

    console.log(JSON.stringify({ auditedAt: new Date().toISOString(), ...audit }, null, 2));
  } finally {
    await prisma.onModuleDestroy();
  }
}

if (require.main === module) {
  void main().catch(() => {
    console.error('Migration audit failed because the database or migration files were unavailable.');
    process.exitCode = 1;
  });
}

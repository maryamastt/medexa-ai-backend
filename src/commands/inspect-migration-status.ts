import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaService } from '../infrastructure/prisma/prisma.service';

export const TARGET_MIGRATION = '20260825_group_k_preauth_p0';

export type FailureStage =
  | 'MIGRATION_FILES_UNAVAILABLE'
  | 'DATABASE_CONNECTION'
  | 'MIGRATION_HISTORY_QUERY';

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

export interface MigrationInspectionReport {
  migrationFiles: {
    resolvedDirectoryPath: string;
    directoryExists: boolean;
    migrationDirectoryCount: number;
    targetDirectory: string;
    targetDirectoryExists: boolean;
  };
  database: {
    prismaConnectionEstablished: boolean;
    migrationHistoryQuerySucceeded: boolean;
    migrationHistoryRowCount: number;
  };
  failStage: FailureStage | null;
  safeErrorClass: string | null;
  safeErrorCode: string | null;
  audit: MigrationAudit | null;
}

export interface MigrationInspectionDependencies {
  migrationDirectoryExists: (migrationsPath: string) => Promise<boolean>;
  readMigrationDirectories: (migrationsPath: string) => Promise<string[]>;
  ensureConnected: () => Promise<boolean>;
  queryMigrationHistory: () => Promise<MigrationRecord[]>;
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

export async function migrationDirectoryExists(migrationsPath: string): Promise<boolean> {
  try {
    return (await stat(migrationsPath)).isDirectory();
  } catch {
    return false;
  }
}

export async function readRepositoryMigrations(migrationsPath: string): Promise<string[]> {
  const entries = await readdir(migrationsPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function safeErrorMetadata(error: unknown): {
  safeErrorClass: string | null;
  safeErrorCode: string | null;
} {
  const className =
    error instanceof Error && /^[A-Za-z][A-Za-z0-9_$]{0,79}$/.test(error.constructor.name)
      ? error.constructor.name
      : null;
  const candidateCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : null;
  const code =
    typeof candidateCode === 'string' && /^(?:P\d{4}|[0-9A-Z]{5})$/.test(candidateCode)
      ? candidateCode
      : null;

  return { safeErrorClass: className, safeErrorCode: code };
}

function createReport(migrationsPath: string): MigrationInspectionReport {
  return {
    migrationFiles: {
      resolvedDirectoryPath: migrationsPath,
      directoryExists: false,
      migrationDirectoryCount: 0,
      targetDirectory: TARGET_MIGRATION,
      targetDirectoryExists: false,
    },
    database: {
      prismaConnectionEstablished: false,
      migrationHistoryQuerySucceeded: false,
      migrationHistoryRowCount: 0,
    },
    failStage: null,
    safeErrorClass: null,
    safeErrorCode: null,
    audit: null,
  };
}

export async function inspectMigrationStatus(
  dependencies: MigrationInspectionDependencies,
  migrationsPath: string,
): Promise<MigrationInspectionReport> {
  const report = createReport(migrationsPath);

  report.migrationFiles.directoryExists = await dependencies.migrationDirectoryExists(
    migrationsPath,
  );
  if (!report.migrationFiles.directoryExists) {
    report.failStage = 'MIGRATION_FILES_UNAVAILABLE';
    return report;
  }

  let repositoryMigrations: string[];
  try {
    repositoryMigrations = await dependencies.readMigrationDirectories(migrationsPath);
  } catch (error: unknown) {
    report.failStage = 'MIGRATION_FILES_UNAVAILABLE';
    Object.assign(report, safeErrorMetadata(error));
    return report;
  }
  report.migrationFiles.migrationDirectoryCount = repositoryMigrations.length;
  report.migrationFiles.targetDirectoryExists = repositoryMigrations.includes(TARGET_MIGRATION);

  try {
    report.database.prismaConnectionEstablished = await dependencies.ensureConnected();
  } catch (error: unknown) {
    report.failStage = 'DATABASE_CONNECTION';
    Object.assign(report, safeErrorMetadata(error));
    return report;
  }
  if (!report.database.prismaConnectionEstablished) {
    report.failStage = 'DATABASE_CONNECTION';
    return report;
  }

  let databaseRecords: MigrationRecord[];
  try {
    databaseRecords = await dependencies.queryMigrationHistory();
  } catch (error: unknown) {
    report.failStage = 'MIGRATION_HISTORY_QUERY';
    Object.assign(report, safeErrorMetadata(error));
    return report;
  }

  report.database.migrationHistoryQuerySucceeded = true;
  report.database.migrationHistoryRowCount = databaseRecords.length;
  report.audit = buildMigrationAudit(repositoryMigrations, databaseRecords);
  return report;
}

export function formatInspectionReport(report: MigrationInspectionReport): string {
  const lines = [
    'MIGRATION_FILES:',
    `RESOLVED_MIGRATIONS_DIRECTORY_PATH=${report.migrationFiles.resolvedDirectoryPath}`,
    `DIRECTORY_EXISTS=${report.migrationFiles.directoryExists}`,
    `MIGRATION_DIRECTORY_COUNT=${report.migrationFiles.migrationDirectoryCount}`,
    `TARGET_DIRECTORY=${report.migrationFiles.targetDirectory}`,
    `TARGET_DIRECTORY_EXISTS=${report.migrationFiles.targetDirectoryExists}`,
    'DATABASE:',
    `PRISMA_CONNECTION_ESTABLISHED=${report.database.prismaConnectionEstablished}`,
    `MIGRATION_HISTORY_QUERY_SUCCEEDED=${report.database.migrationHistoryQuerySucceeded}`,
    `MIGRATION_HISTORY_ROW_COUNT=${report.database.migrationHistoryRowCount}`,
    `FAIL_STAGE=${report.failStage ?? 'NONE'}`,
  ];

  if (report.safeErrorClass) lines.push(`SAFE_ERROR_CLASS=${report.safeErrorClass}`);
  if (report.safeErrorCode) lines.push(`SAFE_ERROR_CODE=${report.safeErrorCode}`);
  if (report.audit) lines.push(`MIGRATION_CLASSIFICATION=${JSON.stringify(report.audit)}`);

  return lines.join('\n');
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
  // Prisma connection errors can include connection details. The inspection
  // emits only allowlisted error metadata and never raw error messages.
  Logger.overrideLogger(false);

  const migrationsPath = resolve(process.cwd(), 'prisma', 'migrations');
  const prisma = new PrismaService(new ConfigService());
  try {
    const report = await inspectMigrationStatus(
      {
        migrationDirectoryExists,
        readMigrationDirectories: readRepositoryMigrations,
        ensureConnected: () => prisma.ensureConnected(),
        queryMigrationHistory: () => readDatabaseMigrations(prisma),
      },
      migrationsPath,
    );
    console.log(formatInspectionReport(report));
    if (report.failStage) process.exitCode = 1;
  } finally {
    await prisma.onModuleDestroy().catch(() => undefined);
  }
}

if (require.main === module) {
  void main().catch(() => {
    console.error('FAIL_STAGE=UNEXPECTED_OPERATIONAL_FAILURE');
    process.exitCode = 1;
  });
}

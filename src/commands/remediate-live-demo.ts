import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { InMemoryRulesStore } from '../infrastructure/rules-engine/catalog';
import { RulesPrismaSync } from '../infrastructure/rules-engine/prisma-sync';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from '../modules/demo_run/demo-rule-definitions';
import { DemoRulesBootstrap } from '../modules/demo_run/demo-rules.bootstrap';
import {
  LiveDemoDataBootstrap,
  type LiveDemoDataBootstrapReport,
} from '../modules/demo_run/live-demo-data.bootstrap';
import { DEMO_RUN_TENANT_ID } from '../modules/demo_run/demo-run.constants';
import {
  buildLiveDemoSchemaContract,
  classifyLiveDemoSchema,
  ddlHash,
  repairDefinitionFor,
  type PhysicalSchemaContract,
  type RepairPlanItem,
  type SchemaAudit,
  type SchemaColumnRow,
  type SchemaConstraintRow,
  type SchemaEnumRow,
  type SchemaIndexRow,
} from './live-demo-schema';

export type RemediationFailureCode =
  | 'DATABASE_CONNECTION'
  | 'SCHEMA_AUDIT_FAILED'
  | 'SCHEMA_OBJECT_UNSAFE_TO_REPAIR'
  | 'SCHEMA_REPAIR_FAILED'
  | 'SCHEMA_POSTCHECK_FAILED'
  | 'DEMO_DATA_PREFLIGHT_FAILED'
  | 'DEMO_DATA_UNSAFE'
  | 'DEMO_DATA_BOOTSTRAP_FAILED'
  | 'DEMO_DATA_VERIFY_FAILED'
  | 'DEMO_RULE_BOOTSTRAP_FAILED'
  | 'DEMO_RULE_VERIFY_FAILED'
  | 'RULES_HYDRATION_FAILED'
  | 'READINESS_BLOCKED'
  | 'E2E_FAILED';

export type DemoRuleVerification = {
  canonicalRuleCount: number;
  canonicalVersionCount: number;
  executableRuleCount: number;
  tenantRuleCount: number;
  tenantVersionCount: number;
};

export type HydrationVerification = {
  hydrated: boolean;
  executableRuleCount: number;
  versionCount: number;
  brvrCount: number;
};

export type RemediationReport = {
  mode: 'dry-run' | 'apply';
  connected: boolean;
  schemaBefore: SchemaAudit | null;
  schemaRepairApplied: boolean;
  repairedObjects: string[];
  schemaAfter: SchemaAudit | null;
  dataBefore: LiveDemoDataBootstrapReport | null;
  dataAfter: LiveDemoDataBootstrapReport | null;
  bootstrap: Awaited<ReturnType<DemoRulesBootstrap['run']>> | null;
  ruleVerification: DemoRuleVerification | null;
  hydration: HydrationVerification | null;
  e2eRequested: boolean;
  e2eSucceeded: boolean | null;
  failureCode: RemediationFailureCode | null;
  safeErrorClass: string | null;
  safeErrorCode: string | null;
};

export interface RemediationDependencies {
  schemaContract: () => PhysicalSchemaContract;
  ensureConnected: () => Promise<boolean>;
  readColumns: (tableNames: string[]) => Promise<SchemaColumnRow[]>;
  readIndexes: (indexNames: string[]) => Promise<SchemaIndexRow[]>;
  readConstraints: (tableNames: string[]) => Promise<SchemaConstraintRow[]>;
  readEnums: (enumNames: string[]) => Promise<SchemaEnumRow[]>;
  applyRepairs: (repairs: RepairPlanItem[]) => Promise<void>;
  bootstrapData: (apply: boolean) => Promise<LiveDemoDataBootstrapReport>;
  bootstrapRules: (apply: boolean) => Promise<Awaited<ReturnType<DemoRulesBootstrap['run']>>>;
  verifyRules: () => Promise<DemoRuleVerification>;
  hydrateRules: () => Promise<HydrationVerification>;
  runE2e?: () => Promise<void>;
}

async function auditSchema(
  dependencies: RemediationDependencies,
  expected: PhysicalSchemaContract,
): Promise<SchemaAudit> {
  const [columns, indexes, constraints, enums] = await Promise.all([
    dependencies.readColumns(expected.tables),
    dependencies.readIndexes(expected.indexes.map((entry) => entry.name)),
    dependencies.readConstraints(expected.tables),
    dependencies.readEnums(expected.enums),
  ]);
  return classifyLiveDemoSchema(expected, columns, indexes, constraints, enums);
}

function safeErrorMetadata(error: unknown): Pick<RemediationReport, 'safeErrorClass' | 'safeErrorCode'> {
  const className =
    error instanceof Error && /^[A-Za-z][A-Za-z0-9_$]{0,79}$/.test(error.constructor.name)
      ? error.constructor.name
      : null;
  const candidate =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : null;
  return {
    safeErrorClass: className,
    safeErrorCode: typeof candidate === 'string' && /^P\d{4}$/.test(candidate) ? candidate : null,
  };
}

function emptyReport(apply: boolean, runE2e: boolean): RemediationReport {
  return {
    mode: apply ? 'apply' : 'dry-run',
    connected: false,
    schemaBefore: null,
    schemaRepairApplied: false,
    repairedObjects: [],
    schemaAfter: null,
    dataBefore: null,
    dataAfter: null,
    bootstrap: null,
    ruleVerification: null,
    hydration: null,
    e2eRequested: runE2e,
    e2eSucceeded: null,
    failureCode: null,
    safeErrorClass: null,
    safeErrorCode: null,
  };
}

export async function runLiveDemoRemediation(
  dependencies: RemediationDependencies,
  options: { apply?: boolean; runE2e?: boolean } = {},
): Promise<RemediationReport> {
  const apply = options.apply === true;
  const runE2e = options.runE2e === true;
  const report = emptyReport(apply, runE2e);
  const fail = (code: RemediationFailureCode, error?: unknown): RemediationReport => {
    report.failureCode = code;
    if (error !== undefined) Object.assign(report, safeErrorMetadata(error));
    return report;
  };

  try {
    report.connected = await dependencies.ensureConnected();
  } catch (error: unknown) {
    return fail('DATABASE_CONNECTION', error);
  }
  if (!report.connected) return fail('DATABASE_CONNECTION');

  let expected: PhysicalSchemaContract;
  try {
    expected = dependencies.schemaContract();
    report.schemaBefore = await auditSchema(dependencies, expected);
  } catch (error: unknown) {
    return fail('SCHEMA_AUDIT_FAILED', error);
  }

  try {
    report.dataBefore = await dependencies.bootstrapData(false);
  } catch (error: unknown) {
    return fail('DEMO_DATA_PREFLIGHT_FAILED', error);
  }

  // Complete preflight happens before the first write. One unsafe required
  // object prevents every otherwise-safe repair from being attempted.
  if (report.schemaBefore.unsafeRepairs.length > 0) {
    return fail('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
  }
  if (report.dataBefore.unsafeItems.length > 0) {
    return fail('DEMO_DATA_UNSAFE');
  }

  if (!report.schemaBefore.complete) {
    if (!apply) return report;
    const repairPlan = report.schemaBefore.safeRepairs;
    try {
      await dependencies.applyRepairs(repairPlan);
      report.schemaRepairApplied = repairPlan.length > 0;
      report.repairedObjects = repairPlan.map((entry) => entry.object);
    } catch (error: unknown) {
      return fail('SCHEMA_REPAIR_FAILED', error);
    }
    try {
      report.schemaAfter = await auditSchema(dependencies, expected);
    } catch (error: unknown) {
      return fail('SCHEMA_POSTCHECK_FAILED', error);
    }
    if (!report.schemaAfter.complete) return fail('SCHEMA_POSTCHECK_FAILED');
  } else {
    report.schemaAfter = report.schemaBefore;
  }

  if (apply) {
    try {
      report.dataAfter = await dependencies.bootstrapData(true);
    } catch (error: unknown) {
      return fail('DEMO_DATA_BOOTSTRAP_FAILED', error);
    }
    if (report.dataAfter.unsafeItems.length > 0) return fail('DEMO_DATA_UNSAFE');
    if (!report.dataAfter.complete) return fail('DEMO_DATA_VERIFY_FAILED');
  }

  try {
    report.bootstrap = await dependencies.bootstrapRules(apply);
  } catch (error: unknown) {
    return fail('DEMO_RULE_BOOTSTRAP_FAILED', error);
  }
  if (!apply) return report;

  try {
    report.ruleVerification = await dependencies.verifyRules();
  } catch (error: unknown) {
    return fail('DEMO_RULE_VERIFY_FAILED', error);
  }
  const expectedRules = DEMO_EXECUTABLE_RULE_DEFINITIONS.length;
  if (
    report.ruleVerification.canonicalRuleCount !== expectedRules ||
    report.ruleVerification.canonicalVersionCount !== expectedRules ||
    report.ruleVerification.executableRuleCount !== expectedRules ||
    report.ruleVerification.tenantRuleCount !== expectedRules ||
    report.ruleVerification.tenantVersionCount !== expectedRules
  ) {
    return fail('DEMO_RULE_VERIFY_FAILED');
  }

  try {
    report.hydration = await dependencies.hydrateRules();
  } catch (error: unknown) {
    return fail('RULES_HYDRATION_FAILED', error);
  }
  if (
    !report.hydration.hydrated ||
    report.hydration.executableRuleCount < expectedRules ||
    report.hydration.versionCount < expectedRules ||
    report.hydration.brvrCount < 3
  ) {
    return fail('RULES_HYDRATION_FAILED');
  }

  if (runE2e) {
    if (!dependencies.runE2e) return fail('E2E_FAILED');
    try {
      await dependencies.runE2e();
      report.e2eSucceeded = true;
    } catch (error: unknown) {
      report.e2eSucceeded = false;
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : null;
      return fail(code === 'READINESS_BLOCKED' ? 'READINESS_BLOCKED' : 'E2E_FAILED', error);
    }
  }
  return report;
}

function auditSummary(value: SchemaAudit | null): string {
  if (!value) return 'NOT_RUN';
  return JSON.stringify({
    requiredTables: value.requiredTableCount,
    requiredColumns: value.requiredColumnCount,
    requiredIndexes: value.requiredIndexCount,
    requiredConstraints: value.requiredConstraintCount,
    requiredEnums: value.requiredEnumCount,
    complete: value.complete,
  });
}

function dataSummary(value: LiveDemoDataBootstrapReport | null): string {
  if (!value) return 'NOT_RUN';
  return JSON.stringify({
    required: value.requiredCount,
    existing: value.existingCount,
    missingBefore: value.missingBefore,
    applied: value.appliedItems,
    missingAfter: value.missingAfter,
    unsafe: value.unsafeItems,
    complete: value.complete,
  });
}

export function formatRemediationReport(report: RemediationReport): string {
  const classification = report.schemaBefore;
  const lines = [
    `MODE=${report.mode}`,
    `PRISMA_CONNECTION_ESTABLISHED=${report.connected}`,
    `SCHEMA_AUDIT_BEFORE=${auditSummary(report.schemaBefore)}`,
    `MISSING_REQUIRED_OBJECTS=${JSON.stringify(classification?.missingRequiredObjects ?? [])}`,
    `MISMATCHED_REQUIRED_OBJECTS=${JSON.stringify(classification?.mismatchedRequiredObjects ?? [])}`,
    `SAFE_REPAIRS=${JSON.stringify(classification?.safeRepairs.map((item) => item.object) ?? [])}`,
    `UNSAFE_REPAIRS=${JSON.stringify(classification?.unsafeRepairs ?? [])}`,
    `NOT_RUNTIME_REQUIRED=${JSON.stringify(classification?.notRuntimeRequired ?? [])}`,
    `AUTH_HISTORY_TABLE_EXISTS=${classification ? classification.authHistory.tableExists : 'NOT_RUN'}`,
    `AUTH_HISTORY_MISSING_COLUMNS=${JSON.stringify(classification?.authHistory.missingColumns ?? [])}`,
    `AUTH_HISTORY_MISMATCHED_COLUMNS=${JSON.stringify(classification?.authHistory.mismatchedColumns ?? [])}`,
    `AUTH_HISTORY_MISSING_INDEXES=${JSON.stringify(classification?.authHistory.missingIndexes ?? [])}`,
    `AUTH_HISTORY_MISSING_CONSTRAINTS=${JSON.stringify(classification?.authHistory.missingConstraints ?? [])}`,
    `AUTH_HISTORY_SAFE_ADDITIVE_REPAIRS=${JSON.stringify(classification?.authHistory.safeAdditiveRepairs ?? [])}`,
    `AUTH_HISTORY_UNSAFE_REPAIRS=${JSON.stringify(classification?.authHistory.unsafeRepairs ?? [])}`,
    `AUTH_HISTORY_UNSAFE_REPAIR_REASONS=${JSON.stringify(classification?.authHistory.unsafeRepairReasons ?? [])}`,
    `DEMO_DATA_PREFLIGHT=${dataSummary(report.dataBefore)}`,
  ];
  for (const repair of report.schemaBefore?.safeRepairs ?? []) {
    lines.push(`OBJECT=${repair.object}`);
    lines.push(`SOURCE_MIGRATION=prisma/migrations/${repair.sourceMigration}/migration.sql`);
    lines.push(`DDL_HASH=${repair.ddlHash}`);
  }
  lines.push(
    `SCHEMA_REPAIR_APPLIED=${report.schemaRepairApplied}`,
    `REPAIRED_OBJECTS=${JSON.stringify(report.repairedObjects)}`,
    `SCHEMA_AUDIT_AFTER=${auditSummary(report.schemaAfter)}`,
    `DEMO_DATA_BOOTSTRAP=${dataSummary(report.dataAfter)}`,
    `DEMO_RULE_BOOTSTRAP=${report.bootstrap ? JSON.stringify(report.bootstrap) : 'NOT_RUN'}`,
    `DEMO_RULE_VERIFICATION=${report.ruleVerification ? JSON.stringify(report.ruleVerification) : 'NOT_RUN'}`,
    `RULES_HYDRATION=${report.hydration ? JSON.stringify(report.hydration) : 'NOT_RUN'}`,
    `E2E_REQUESTED=${report.e2eRequested}`,
    `E2E_SUCCEEDED=${report.e2eSucceeded === null ? 'NOT_RUN' : report.e2eSucceeded}`,
    `FAIL_STAGE=${report.failureCode ?? 'NONE'}`,
  );
  if (report.safeErrorClass) lines.push(`SAFE_ERROR_CLASS=${report.safeErrorClass}`);
  if (report.safeErrorCode) lines.push(`SAFE_ERROR_CODE=${report.safeErrorCode}`);
  return lines.join('\n');
}

async function readColumns(prisma: PrismaService, tableNames: string[]): Promise<SchemaColumnRow[]> {
  return prisma.raw.$queryRaw<SchemaColumnRow[]>(Prisma.sql`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default,
           character_maximum_length, datetime_precision,
           is_generated, generation_expression
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN (${Prisma.join(tableNames)})
  `);
}

async function applySchemaRepairs(
  prisma: PrismaService,
  repairs: RepairPlanItem[],
): Promise<void> {
  await prisma.raw.$transaction(async (transaction) => {
    for (const repair of repairs) {
      const definition = repairDefinitionFor(repair.object);
      if (
        !definition ||
        !definition.safeWhenMissing ||
        definition.sourceMigration !== repair.sourceMigration ||
        ddlHash(definition.ddl) !== repair.ddlHash
      ) {
        throw new Error('Repair plan failed allowlist validation');
      }
      for (const statement of definition.statements) {
        await transaction.$executeRaw(Prisma.raw(statement));
      }
      if (definition.kind === 'table') {
        const table = repair.object.slice('table:'.length);
        const rows = await transaction.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
          SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name = ${table}
          ) AS exists
        `);
        if (rows.length !== 1 || rows[0].exists !== true) {
          throw new Error('Repair postcheck failed');
        }
        continue;
      }
      if (definition.kind === 'index') {
        const rows = await transaction.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
          SELECT EXISTS (
            SELECT 1
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = ${definition.precheck.table}
              AND indexname = ${repair.object.slice(repair.object.lastIndexOf('.') + 1)}
          ) AS exists
        `);
        if (rows.length !== 1 || rows[0].exists !== true) {
          throw new Error('Repair postcheck failed');
        }
        continue;
      }
      if (definition.kind === 'constraint') {
        const rows = await transaction.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
          SELECT EXISTS (
            SELECT 1
            FROM information_schema.table_constraints
            WHERE table_schema = 'public'
              AND table_name = ${definition.precheck.table}
              AND constraint_name = ${repair.object.slice(repair.object.lastIndexOf('.') + 1)}
          ) AS exists
        `);
        if (rows.length !== 1 || rows[0].exists !== true) {
          throw new Error('Repair postcheck failed');
        }
        continue;
      }
      const separator = repair.object.indexOf('.');
      const table = repair.object.slice(0, separator);
      const column = repair.object.slice(separator + 1);
      const rows = await transaction.$queryRaw<SchemaColumnRow[]>(Prisma.sql`
        SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default,
               character_maximum_length, datetime_precision,
               is_generated, generation_expression
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ${table}
          AND column_name = ${column}
      `);
      if (rows.length !== 1 || !definition.postcheck(rows[0])) {
        throw new Error('Repair postcheck failed');
      }
    }
  }, { maxWait: 10_000, timeout: 60_000 });
}

async function readIndexes(prisma: PrismaService, indexNames: string[]): Promise<SchemaIndexRow[]> {
  return prisma.raw.$queryRaw<SchemaIndexRow[]>(Prisma.sql`
    SELECT tablename, indexname
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (${Prisma.join(indexNames)})
  `);
}

async function readConstraints(
  prisma: PrismaService,
  tableNames: string[],
): Promise<SchemaConstraintRow[]> {
  return prisma.raw.$queryRaw<SchemaConstraintRow[]>(Prisma.sql`
    SELECT table_name, constraint_name, constraint_type
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
      AND table_name IN (${Prisma.join(tableNames)})
  `);
}

async function readEnums(prisma: PrismaService, enumNames: string[]): Promise<SchemaEnumRow[]> {
  if (enumNames.length === 0) return [];
  return prisma.raw.$queryRaw<SchemaEnumRow[]>(Prisma.sql`
    SELECT t.typname AS type_name
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typtype = 'e'
      AND t.typname IN (${Prisma.join(enumNames)})
  `);
}

async function verifyDemoRules(prisma: PrismaService): Promise<DemoRuleVerification> {
  const codes = DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.code);
  return prisma.runWithTenant(
    { tenantId: DEMO_RUN_TENANT_ID, role: 'service' },
    async () => {
      const rules = await prisma.db.rule.findMany({
        where: { tenantId: DEMO_RUN_TENANT_ID, code: { in: codes }, deletedAt: null },
        select: { id: true, status: true },
      });
      const [versions, tenantRuleCount, tenantVersionCount] = await Promise.all([
        prisma.db.ruleVersion.count({
          where: { ruleId: { in: rules.map((rule) => rule.id) }, version: 1 },
        }),
        prisma.db.rule.count({
          where: { tenantId: DEMO_RUN_TENANT_ID, deletedAt: null },
        }),
        prisma.db.ruleVersion.count({
          where: { rule: { tenantId: DEMO_RUN_TENANT_ID, deletedAt: null } },
        }),
      ]);
      return {
        canonicalRuleCount: rules.length,
        canonicalVersionCount: versions,
        executableRuleCount: rules.filter((rule) => rule.status === 'Active').length,
        tenantRuleCount,
        tenantVersionCount,
      };
    },
  );
}

async function hydrateDemoRules(prisma: PrismaService): Promise<HydrationVerification> {
  const store = new InMemoryRulesStore();
  const sync = new RulesPrismaSync(store, prisma);
  const hydrated = await sync.ensureTenantHydrated(DEMO_RUN_TENANT_ID);
  const snapshot = store.snapshot(DEMO_RUN_TENANT_ID);
  const codes = new Set<string>(
    DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.code),
  );
  return {
    hydrated,
    executableRuleCount: snapshot.executable.filter((rule) => codes.has(rule.code)).length,
    versionCount: snapshot.versions.filter((version) =>
      snapshot.executable.some((rule) => codes.has(rule.code) && rule.id === version.ruleId),
    ).length,
    brvrCount: snapshot.brvr.length,
  };
}

function parseArgs(argv: string[]): { apply: boolean; runE2e: boolean } {
  const allowed = new Set(['--apply', '--dry-run', '--run-e2e']);
  const unknown = argv.filter((arg) => !allowed.has(arg));
  if (unknown.length) throw new Error('Unsupported remediation argument');
  if (argv.includes('--apply') && argv.includes('--dry-run')) {
    throw new Error('Conflicting remediation modes');
  }
  return { apply: argv.includes('--apply'), runE2e: argv.includes('--run-e2e') };
}

async function main(): Promise<void> {
  Logger.overrideLogger(false);
  const options = parseArgs(process.argv.slice(2));
  const prisma = new PrismaService(new ConfigService());
  const dataBootstrap = new LiveDemoDataBootstrap(prisma);
  const bootstrap = new DemoRulesBootstrap(prisma);
  try {
    const report = await runLiveDemoRemediation(
      {
        schemaContract: buildLiveDemoSchemaContract,
        ensureConnected: () => prisma.ensureConnected(),
        readColumns: (tables) => readColumns(prisma, tables),
        readIndexes: (indexes) => readIndexes(prisma, indexes),
        readConstraints: (tables) => readConstraints(prisma, tables),
        readEnums: (enums) => readEnums(prisma, enums),
        applyRepairs: (repairs) => applySchemaRepairs(prisma, repairs),
        bootstrapData: (apply) => dataBootstrap.run({ apply }),
        bootstrapRules: (apply) => bootstrap.run({ apply }),
        verifyRules: () => verifyDemoRules(prisma),
        hydrateRules: () => hydrateDemoRules(prisma),
        runE2e: async () => {
          const { runLivePipelineE2e } = await import('./run-live-pipeline-e2e');
          await runLivePipelineE2e();
        },
      },
      options,
    );
    console.log(formatRemediationReport(report));
    if (report.failureCode || (options.apply && !report.schemaAfter?.complete)) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.onModuleDestroy().catch(() => undefined);
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const safe = safeErrorMetadata(error);
    console.error('FAIL_STAGE=UNEXPECTED_OPERATIONAL_FAILURE');
    if (safe.safeErrorClass) console.error(`SAFE_ERROR_CLASS=${safe.safeErrorClass}`);
    if (safe.safeErrorCode) console.error(`SAFE_ERROR_CODE=${safe.safeErrorCode}`);
    process.exitCode = 1;
  });
}

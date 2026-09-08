import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { InMemoryRulesStore } from '../infrastructure/rules-engine/catalog';
import { RulesPrismaSync } from '../infrastructure/rules-engine/prisma-sync';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from '../modules/demo_run/demo-rule-definitions';
import { DemoRulesBootstrap } from '../modules/demo_run/demo-rules.bootstrap';
import { DEMO_RUN_TENANT_ID } from '../modules/demo_run/demo-run.constants';

export const PROCEDURE_CODES_MIGRATION = '20260825_group_k_preauth_p0';
export const PROCEDURE_CODES_STATEMENT =
  "ALTER TABLE rule ADD COLUMN IF NOT EXISTS procedure_codes TEXT[] NOT NULL DEFAULT '{}'";

/**
 * Prisma reads all scalar fields unless a select is supplied. These are the
 * models touched by the exact readiness + DEMO-1/2/3 live path, including the
 * rule catalogue segments that readiness hydrates before declaring itself OK.
 */
export const REQUIRED_LIVE_DEMO_MODELS = [
  'Tenant',
  'Payer',
  'Coverage',
  'Patient',
  'Facility',
  'AppUser',
  'Visit',
  'EligibilityCheck',
  'EligibilityCheckItem',
  'EligibilityBenefit',
  'Encounter',
  'ConsultationNote',
  'ServiceOrder',
  'DictCpt',
  'DictIcd10cm',
  'AuthorizationRequest',
  'DocumentRequirement',
  'PriorAuthPolicy',
  'PreauthOperation',
  'AuthorizationRequestHistory',
  'Case',
  'Diagnosis',
  'ServiceLine',
  'Rule',
  'RuleVersion',
  'AdmissionRule',
  'Divergence',
  'DivergenceResolution',
  'RegulatoryRule',
  'BrvrRule',
  'ResolutionCategory',
  'RuleLayerResult',
  'AgentRun',
  'ModelInvocationLog',
  'AgentDecision',
  'OutboxEvent',
  'ClaimSubmission',
  'EclaimPayload',
  'ScrubFinding',
  'Resubmission',
  'Remittance',
  'RemitLine',
  'Reconciliation',
  'Variance',
  'ReconException',
  'DenialCode',
  'DenialCase',
  'Appeal',
  'EvidenceItem',
  'AppealAssignment',
  'RecoveryCase',
  'HicalReport',
] as const;

export const REQUIRED_LIVE_DEMO_INDEXES = [
  { table: 'rule', name: 'rule_tenant_id_code_key' },
  { table: 'rule_version', name: 'rule_version_rule_id_version_key' },
] as const;

type DmmfField = { name: string; dbName?: string | null; kind: string; type: string };
type DmmfModel = { name: string; dbName?: string | null; fields: DmmfField[] };

export type SchemaColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
  column_default: string | null;
};

export type SchemaIndexRow = { tablename: string; indexname: string };
export type SchemaEnumRow = { type_name: string };
export type SchemaConstraintRow = { table_name: string; constraint_type: string };

export type ExpectedSchema = {
  tables: string[];
  columns: Array<{ table: string; column: string; sourceMigration: string }>;
  indexes: Array<{ table: string; name: string; sourceMigration: string }>;
  constraints: Array<{ table: string; type: 'PRIMARY KEY'; sourceMigration: string }>;
  enums: Array<{ name: string; sourceMigration: string }>;
};

export type SchemaAudit = {
  requiredTableCount: number;
  requiredColumnCount: number;
  requiredIndexCount: number;
  requiredConstraintCount: number;
  requiredEnumCount: number;
  missingTables: string[];
  missingColumns: string[];
  missingIndexes: string[];
  missingConstraints: string[];
  missingEnums: string[];
  mismatchedObjects: string[];
  repairableObjects: string[];
  complete: boolean;
};

export type RemediationFailureCode =
  | 'DATABASE_CONNECTION'
  | 'SCHEMA_AUDIT_FAILED'
  | 'SCHEMA_OBJECT_AMBIGUOUS'
  | 'SCHEMA_REPAIR_FAILED'
  | 'SCHEMA_POSTCHECK_FAILED'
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
  ensureConnected: () => Promise<boolean>;
  readColumns: (tableNames: string[]) => Promise<SchemaColumnRow[]>;
  readIndexes: (indexNames: string[]) => Promise<SchemaIndexRow[]>;
  readConstraints: (tableNames: string[]) => Promise<SchemaConstraintRow[]>;
  readEnums: (enumNames: string[]) => Promise<SchemaEnumRow[]>;
  repairProcedureCodes: () => Promise<void>;
  bootstrapRules: (apply: boolean) => Promise<Awaited<ReturnType<DemoRulesBootstrap['run']>>>;
  verifyRules: () => Promise<DemoRuleVerification>;
  hydrateRules: () => Promise<HydrationVerification>;
  runE2e?: () => Promise<void>;
}

function migrationFor(model: string, field?: string): string {
  if (model === 'PreauthOperation' || model === 'AuthorizationRequestHistory') {
    return '20260902120000_preauth_operation_and_history';
  }
  if (model === 'Rule' && field === 'procedureCodes') return PROCEDURE_CODES_MIGRATION;
  if (
    (model === 'Rule' && (field === 'encounterClass' || field === 'facilityId')) ||
    (model === 'AuthorizationRequest' && field === 'necessityNarrative') ||
    (model === 'DocumentRequirement' && (field === 'kind' || field === 'requiredBy'))
  ) {
    return PROCEDURE_CODES_MIGRATION;
  }
  return '0_squashed_baseline';
}

export function buildExpectedSchema(): ExpectedSchema {
  const datamodel = Prisma.dmmf.datamodel as unknown as {
    models: DmmfModel[];
  };
  const selected = REQUIRED_LIVE_DEMO_MODELS.map((name) => {
    const model = datamodel.models.find((candidate) => candidate.name === name);
    if (!model) throw new Error(`Required Prisma model is unavailable: ${name}`);
    return model;
  });
  const usedEnumNames = new Set(
    selected.flatMap((model) =>
      model.fields.filter((field) => field.kind === 'enum').map((field) => field.type),
    ),
  );

  return {
    tables: selected.map((model) => model.dbName ?? model.name),
    columns: selected.flatMap((model) => {
      const table = model.dbName ?? model.name;
      return model.fields
        .filter((field) => field.kind !== 'object')
        .map((field) => ({
          table,
          column: field.dbName ?? field.name,
          sourceMigration: migrationFor(model.name, field.name),
        }));
    }),
    indexes: REQUIRED_LIVE_DEMO_INDEXES.map((index) => ({
      ...index,
      sourceMigration: '0_squashed_baseline',
    })),
    constraints: selected.map((model) => ({
      table: model.dbName ?? model.name,
      type: 'PRIMARY KEY' as const,
      sourceMigration: migrationFor(model.name),
    })),
    enums: [...usedEnumNames]
      .sort()
      .map((name) => ({
        name,
        sourceMigration: '0_squashed_baseline',
      })),
  };
}

function isExpectedProcedureCodesShape(row: SchemaColumnRow): boolean {
  const normalizedDefault = (row.column_default ?? '').replace(/\s+/g, '').toLowerCase();
  const emptyTextArrayDefault =
    normalizedDefault.includes("'{}'::text[]") ||
    normalizedDefault.includes('array[]::text[]');
  return (
    row.data_type === 'ARRAY' &&
    row.udt_name === '_text' &&
    row.is_nullable === 'NO' &&
    emptyTextArrayDefault
  );
}

export function classifySchemaAudit(
  expected: ExpectedSchema,
  columns: SchemaColumnRow[],
  indexes: SchemaIndexRow[],
  constraints: SchemaConstraintRow[],
  enums: SchemaEnumRow[],
): SchemaAudit {
  const actualTables = new Set(columns.map((row) => row.table_name));
  const actualColumns = new Map(
    columns.map((row) => [`${row.table_name}.${row.column_name}`, row]),
  );
  const actualIndexes = new Set(indexes.map((row) => `${row.tablename}.${row.indexname}`));
  const actualConstraints = new Set(
    constraints.map((row) => `${row.table_name}.${row.constraint_type}`),
  );
  const actualEnums = new Set(enums.map((row) => row.type_name));
  const missingTables = expected.tables.filter((table) => !actualTables.has(table));
  const missingColumns = expected.columns
    .filter((entry) => !actualColumns.has(`${entry.table}.${entry.column}`))
    .map((entry) => `${entry.table}.${entry.column}`);
  const missingIndexes = expected.indexes
    .filter((entry) => !actualIndexes.has(`${entry.table}.${entry.name}`))
    .map((entry) => `${entry.table}.${entry.name}`);
  const missingConstraints = expected.constraints
    .filter((entry) => !actualConstraints.has(`${entry.table}.${entry.type}`))
    .map((entry) => `${entry.table}.${entry.type}`);
  const missingEnums = expected.enums
    .filter((entry) => !actualEnums.has(entry.name))
    .map((entry) => entry.name);
  const mismatchedObjects: string[] = [];
  const procedureCodes = actualColumns.get('rule.procedure_codes');
  if (procedureCodes && !isExpectedProcedureCodesShape(procedureCodes)) {
    mismatchedObjects.push('rule.procedure_codes');
  }
  const repairableObjects =
    missingColumns.includes('rule.procedure_codes') && !missingTables.includes('rule')
      ? ['rule.procedure_codes']
      : [];
  const complete =
    missingTables.length === 0 &&
    missingColumns.length === 0 &&
    missingIndexes.length === 0 &&
    missingConstraints.length === 0 &&
    missingEnums.length === 0 &&
    mismatchedObjects.length === 0;
  return {
    requiredTableCount: expected.tables.length,
    requiredColumnCount: expected.columns.length,
    requiredIndexCount: expected.indexes.length,
    requiredConstraintCount: expected.constraints.length,
    requiredEnumCount: expected.enums.length,
    missingTables,
    missingColumns,
    missingIndexes,
    missingConstraints,
    missingEnums,
    mismatchedObjects,
    repairableObjects,
    complete,
  };
}

async function auditSchema(
  dependencies: RemediationDependencies,
  expected: ExpectedSchema,
): Promise<SchemaAudit> {
  const [columns, indexes, constraints, enums] = await Promise.all([
    dependencies.readColumns(expected.tables),
    dependencies.readIndexes(expected.indexes.map((entry) => entry.name)),
    dependencies.readConstraints(expected.tables),
    dependencies.readEnums(expected.enums.map((entry) => entry.name)),
  ]);
  return classifySchemaAudit(expected, columns, indexes, constraints, enums);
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

function hasUnrepairableDrift(audit: SchemaAudit): boolean {
  const nonRepairableColumns = audit.missingColumns.filter(
    (column) => column !== 'rule.procedure_codes',
  );
  return (
    audit.missingTables.length > 0 ||
    nonRepairableColumns.length > 0 ||
    audit.missingIndexes.length > 0 ||
    audit.missingConstraints.length > 0 ||
    audit.missingEnums.length > 0 ||
    audit.mismatchedObjects.length > 0
  );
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

  let expected: ExpectedSchema;
  try {
    expected = buildExpectedSchema();
    report.schemaBefore = await auditSchema(dependencies, expected);
  } catch (error: unknown) {
    return fail('SCHEMA_AUDIT_FAILED', error);
  }
  if (hasUnrepairableDrift(report.schemaBefore)) return fail('SCHEMA_OBJECT_AMBIGUOUS');

  if (!report.schemaBefore.complete) {
    if (!apply) return report;
    try {
      await dependencies.repairProcedureCodes();
      report.schemaRepairApplied = true;
      report.repairedObjects.push('rule.procedure_codes');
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
  if (
    report.ruleVerification.canonicalRuleCount !== DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
    report.ruleVerification.canonicalVersionCount !== DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
    report.ruleVerification.executableRuleCount !== DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
    report.ruleVerification.tenantRuleCount !== DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
    report.ruleVerification.tenantVersionCount !== DEMO_EXECUTABLE_RULE_DEFINITIONS.length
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
    report.hydration.executableRuleCount < DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
    report.hydration.versionCount < DEMO_EXECUTABLE_RULE_DEFINITIONS.length ||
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

export function formatRemediationReport(report: RemediationReport): string {
  const audit = (value: SchemaAudit | null) =>
    value
      ? JSON.stringify({
          requiredTables: value.requiredTableCount,
          requiredColumns: value.requiredColumnCount,
          requiredIndexes: value.requiredIndexCount,
          requiredConstraints: value.requiredConstraintCount,
          requiredEnums: value.requiredEnumCount,
          missingTables: value.missingTables,
          missingColumns: value.missingColumns,
          missingIndexes: value.missingIndexes,
          missingConstraints: value.missingConstraints,
          missingEnums: value.missingEnums,
          mismatchedObjects: value.mismatchedObjects,
          repairableObjects: value.repairableObjects,
          complete: value.complete,
        })
      : 'NOT_RUN';
  const lines = [
    `MODE=${report.mode}`,
    `PRISMA_CONNECTION_ESTABLISHED=${report.connected}`,
    `SCHEMA_AUDIT_BEFORE=${audit(report.schemaBefore)}`,
    `SCHEMA_REPAIR_APPLIED=${report.schemaRepairApplied}`,
    `SCHEMA_REPAIR_SOURCE=prisma/migrations/${PROCEDURE_CODES_MIGRATION}/migration.sql`,
    `SCHEMA_REPAIR_STATEMENT=${PROCEDURE_CODES_STATEMENT};`,
    `REPAIRED_OBJECTS=${JSON.stringify(report.repairedObjects)}`,
    `SCHEMA_AUDIT_AFTER=${audit(report.schemaAfter)}`,
    `DEMO_RULE_BOOTSTRAP=${report.bootstrap ? JSON.stringify(report.bootstrap) : 'NOT_RUN'}`,
    `DEMO_RULE_VERIFICATION=${report.ruleVerification ? JSON.stringify(report.ruleVerification) : 'NOT_RUN'}`,
    `RULES_HYDRATION=${report.hydration ? JSON.stringify(report.hydration) : 'NOT_RUN'}`,
    `E2E_REQUESTED=${report.e2eRequested}`,
    `E2E_SUCCEEDED=${report.e2eSucceeded === null ? 'NOT_RUN' : report.e2eSucceeded}`,
    `FAIL_STAGE=${report.failureCode ?? 'NONE'}`,
  ];
  if (report.safeErrorClass) lines.push(`SAFE_ERROR_CLASS=${report.safeErrorClass}`);
  if (report.safeErrorCode) lines.push(`SAFE_ERROR_CODE=${report.safeErrorCode}`);
  return lines.join('\n');
}

async function readColumns(prisma: PrismaService, tableNames: string[]): Promise<SchemaColumnRow[]> {
  return prisma.raw.$queryRaw<SchemaColumnRow[]>(Prisma.sql`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN (${Prisma.join(tableNames)})
  `);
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
    SELECT table_name, constraint_type
    FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND constraint_type = 'PRIMARY KEY'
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
  const bootstrap = new DemoRulesBootstrap(prisma);
  try {
    const report = await runLiveDemoRemediation(
      {
        ensureConnected: () => prisma.ensureConnected(),
        readColumns: (tables) => readColumns(prisma, tables),
        readIndexes: (indexes) => readIndexes(prisma, indexes),
        readConstraints: (tables) => readConstraints(prisma, tables),
        readEnums: (enums) => readEnums(prisma, enums),
        repairProcedureCodes: async () => {
          await prisma.raw.$executeRaw(Prisma.sql`
            ALTER TABLE rule
            ADD COLUMN IF NOT EXISTS procedure_codes TEXT[] NOT NULL DEFAULT '{}'
          `);
        },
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

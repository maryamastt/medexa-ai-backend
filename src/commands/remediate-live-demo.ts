import { PROVENANCE_UUID_LOCK_STATEMENTS } from './provenance-uuid-repair';
import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { tenantAls } from '../common/tenancy/tenant-context';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { InMemoryRulesStore } from '../infrastructure/rules-engine/catalog';
import { RulesPrismaSync } from '../infrastructure/rules-engine/prisma-sync';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from '../modules/demo_run/demo-rule-definitions';
import { DemoRulesBootstrap, type DemoRulesBootstrapReport } from '../modules/demo_run/demo-rules.bootstrap';
import {
  LiveDemoDataBootstrap,
  type LiveDemoDataBootstrapReport,
  type LiveDemoDataInspection,
} from '../modules/demo_run/live-demo-data.bootstrap';
import {
  inspectLiveDemoRulesRaw,
  inspectLiveDemoSeedRaw,
} from '../modules/demo_run/live-demo-seed-preflight';
import { DEMO_RUN_TENANT_ID } from '../modules/demo_run/demo-run.constants';
import { readLiveAuroraCatalogSnapshot } from './live-aurora-catalog';
import {
  buildLiveAuroraRepairPlan,
  classifyLiveAuroraDrift,
  compileLiveAuroraRepairStatements,
  verifyLiveAuroraAuthoritativeSources,
  type DriftObjectResult,
  type LiveAuroraDriftReport,
} from './live-aurora-drift';

export type RemediationFailureCode =
  | 'DATABASE_CONNECTION'
  | 'AUTHORITATIVE_SOURCE_FAILED'
  | 'SCHEMA_AUDIT_FAILED'
  | 'SCHEMA_OBJECT_UNSAFE_TO_REPAIR'
  | 'DEMO_DATA_PREFLIGHT_FAILED'
  | 'DEMO_DATA_UNSAFE'
  | 'DEMO_RULE_PREFLIGHT_FAILED'
  | 'DEMO_RULE_UNSAFE'
  | 'APPLY_TRANSACTION_FAILED'
  | 'SCHEMA_POSTCHECK_FAILED'
  | 'DEMO_DATA_VERIFY_FAILED'
  | 'DEMO_RULE_VERIFY_FAILED'
  | 'RULES_HYDRATION_FAILED'
  | 'READINESS_BLOCKED'
  | 'E2E_FAILED';

export type AuthoritativeSources = Awaited<ReturnType<typeof verifyLiveAuroraAuthoritativeSources>>;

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

export type ApplyResult = {
  schemaAfter: LiveAuroraDriftReport;
  repairedObjects: string[];
  dataAfter: LiveDemoDataBootstrapReport;
  bootstrap: DemoRulesBootstrapReport;
};

export type RemediationReport = {
  mode: 'dry-run' | 'apply';
  connected: boolean;
  authority: AuthoritativeSources | null;
  schemaBefore: LiveAuroraDriftReport | null;
  plannedRepairs: string[];
  blockedObjects: string[];
  schemaRepairApplied: boolean;
  repairedObjects: string[];
  schemaAfter: LiveAuroraDriftReport | null;
  dataBefore: LiveDemoDataInspection | null;
  ruleDataBefore: LiveDemoDataInspection | null;
  dataAfter: LiveDemoDataBootstrapReport | null;
  bootstrap: DemoRulesBootstrapReport | null;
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
  verifySources: () => Promise<AuthoritativeSources>;
  auditSchema: (canonicalExpression: string) => Promise<LiveAuroraDriftReport>;
  preflightData: () => Promise<LiveDemoDataInspection>;
  preflightRules: () => Promise<LiveDemoDataInspection>;
  applyTransaction: (
    repairs: readonly DriftObjectResult[],
    authority: AuthoritativeSources,
  ) => Promise<ApplyResult>;
  verifyRules: () => Promise<DemoRuleVerification>;
  hydrateRules: () => Promise<HydrationVerification>;
  runE2e?: () => Promise<void>;
}

function safeErrorMetadata(error: unknown): Pick<RemediationReport, 'safeErrorClass' | 'safeErrorCode'> {
  const className = error instanceof Error && /^[A-Za-z][A-Za-z0-9_$]{0,79}$/.test(error.constructor.name)
    ? error.constructor.name
    : null;
  const candidate = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: unknown }).code
    : null;
  return {
    safeErrorClass: className,
    safeErrorCode: typeof candidate === 'string' && /^P\d{4}$/.test(candidate) ? candidate : null,
  };
}

function emptyReport(apply: boolean, runE2e: boolean): RemediationReport {
  return {
    mode: apply ? 'apply' : 'dry-run', connected: false, authority: null,
    schemaBefore: null, plannedRepairs: [], blockedObjects: [],
    schemaRepairApplied: false, repairedObjects: [], schemaAfter: null,
    dataBefore: null, ruleDataBefore: null, dataAfter: null, bootstrap: null,
    ruleVerification: null, hydration: null, e2eRequested: runE2e,
    e2eSucceeded: null, failureCode: null, safeErrorClass: null, safeErrorCode: null,
  };
}

function postcheckAcceptable(report: LiveAuroraDriftReport): boolean {
  const plan = buildLiveAuroraRepairPlan(report);
  return plan.repairs.length === 0 && plan.unexpectedUnsafe.length === 0;
}

/** Acquire before the SERIALIZABLE transaction's first catalog/data snapshot. */
export async function lockProvenanceBeforePreflight(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>, repairs: readonly DriftObjectResult[],
): Promise<void> {
  compileLiveAuroraRepairStatements(repairs);
  if (repairs.some((r) => r.object === 'provenance.model_invocation_id' && r.classification === 'MISMATCHED_SAFE_REPAIR')) {
    for (const statement of PROVENANCE_UUID_LOCK_STATEMENTS) await tx.$executeRaw(Prisma.raw(statement));
  }
}

export function assertProvenanceConversionWasLocked(current: readonly DriftObjectResult[], requested: readonly DriftObjectResult[]): void {
  if (current.some((r) => r.object === 'provenance.model_invocation_id' && r.classification === 'MISMATCHED_SAFE_REPAIR')
    && !requested.some((r) => r.object === 'provenance.model_invocation_id' && r.classification === 'MISMATCHED_SAFE_REPAIR')) {
    throw new Error('Provenance became a conversion after the unlocked transaction snapshot; retry preflight');
  }
}

/** Called only after transaction-local schema/data/rule preflights complete. */
export async function executeLiveAuroraSchemaRepairs(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  repairs: readonly DriftObjectResult[],
): Promise<void> {
  const statements = compileLiveAuroraRepairStatements(repairs);
  if (statements.length > 0) await tx.$executeRaw(Prisma.sql`SET LOCAL search_path = public`);
  for (const statement of statements) await tx.$executeRaw(Prisma.raw(statement));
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

  try {
    report.authority = await dependencies.verifySources();
  } catch (error: unknown) {
    return fail('AUTHORITATIVE_SOURCE_FAILED', error);
  }
  try {
    report.schemaBefore = await dependencies.auditSchema(
      report.authority.canonicalMeasuredMinutesExpression,
    );
  } catch (error: unknown) {
    return fail('SCHEMA_AUDIT_FAILED', error);
  }
  let schemaPlan;
  try {
    schemaPlan = buildLiveAuroraRepairPlan(report.schemaBefore);
  } catch (error: unknown) {
    return fail('SCHEMA_AUDIT_FAILED', error);
  }
  report.plannedRepairs = schemaPlan.repairs.map((item) => item.object);
  report.blockedObjects = schemaPlan.blocked.map((item) => item.object);

  // Stable-key raw SQL only: these complete before the first schema/data write.
  try {
    report.dataBefore = await dependencies.preflightData();
  } catch (error: unknown) {
    return fail('DEMO_DATA_PREFLIGHT_FAILED', error);
  }
  try {
    report.ruleDataBefore = await dependencies.preflightRules();
  } catch (error: unknown) {
    return fail('DEMO_RULE_PREFLIGHT_FAILED', error);
  }

  if (schemaPlan.unexpectedUnsafe.length > 0) {
    return fail('SCHEMA_OBJECT_UNSAFE_TO_REPAIR');
  }
  if (report.dataBefore.unsafeItems.length > 0) return fail('DEMO_DATA_UNSAFE');
  if (report.ruleDataBefore.unsafeItems.length > 0) return fail('DEMO_RULE_UNSAFE');
  if (!apply) return report;

  let applied: ApplyResult;
  try {
    applied = await dependencies.applyTransaction(schemaPlan.repairs, report.authority);
  } catch (error: unknown) {
    return fail('APPLY_TRANSACTION_FAILED', error);
  }
  report.schemaAfter = applied.schemaAfter;
  report.dataAfter = applied.dataAfter;
  report.bootstrap = applied.bootstrap;
  report.schemaRepairApplied = applied.repairedObjects.length > 0;
  report.repairedObjects = [...applied.repairedObjects];
  report.blockedObjects = buildLiveAuroraRepairPlan(applied.schemaAfter).blocked
    .map((item) => item.object);

  if (!postcheckAcceptable(applied.schemaAfter)) return fail('SCHEMA_POSTCHECK_FAILED');
  if (!applied.dataAfter.complete || applied.dataAfter.unsafeItems.length > 0) {
    return fail('DEMO_DATA_VERIFY_FAILED');
  }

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
    report.ruleVerification.tenantRuleCount < expectedRules ||
    report.ruleVerification.tenantVersionCount < expectedRules
  ) return fail('DEMO_RULE_VERIFY_FAILED');

  try {
    report.hydration = await dependencies.hydrateRules();
  } catch (error: unknown) {
    return fail('RULES_HYDRATION_FAILED', error);
  }
  if (!report.hydration.hydrated ||
      report.hydration.executableRuleCount < expectedRules ||
      report.hydration.versionCount < expectedRules ||
      report.hydration.brvrCount < 3) {
    return fail('RULES_HYDRATION_FAILED');
  }

  if (runE2e) {
    if (!dependencies.runE2e) return fail('E2E_FAILED');
    try {
      await dependencies.runE2e();
      report.e2eSucceeded = true;
    } catch (error: unknown) {
      report.e2eSucceeded = false;
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : null;
      return fail(code === 'READINESS_BLOCKED' ? 'READINESS_BLOCKED' : 'E2E_FAILED', error);
    }
  }
  return report;
}

function classificationCounts(value: LiveAuroraDriftReport | null): Record<string, number> {
  return (value?.objects ?? []).reduce<Record<string, number>>((counts, item) => {
    counts[item.classification] = (counts[item.classification] ?? 0) + 1;
    return counts;
  }, {});
}

function inspectionSummary(value: LiveDemoDataInspection | null): string {
  return value ? JSON.stringify({
    existing: value.existingItems,
    missing: value.missingItems,
    unsafe: value.unsafeItems,
  }) : 'NOT_RUN';
}

export function formatRemediationReport(report: RemediationReport): string {
  const lines = [
    `MODE=${report.mode}`,
    `PRISMA_CONNECTION_ESTABLISHED=${report.connected}`,
    `SCHEMA_SHA256=${report.authority?.schemaSha256 ?? 'NOT_VERIFIED'}`,
    `EXPECTED_OBJECTS=${report.schemaBefore?.expectedObjectCount ?? 'NOT_RUN'}`,
    `CLASSIFIED_OBJECTS=${report.schemaBefore?.classifiedObjectCount ?? 'NOT_RUN'}`,
    `ALL_OBJECTS_CLASSIFIED=${report.schemaBefore?.allObjectsClassified ?? 'NOT_RUN'}`,
    `SCHEMA_CLASSIFICATION_COUNTS=${JSON.stringify(classificationCounts(report.schemaBefore))}`,
    `SAFE_SCHEMA_REPAIRS=${JSON.stringify(report.plannedRepairs)}`,
    `BLOCKED_SCHEMA_OBJECTS=${JSON.stringify(report.blockedObjects)}`,
    `DEMO_DATA_PREFLIGHT=${inspectionSummary(report.dataBefore)}`,
    `DEMO_RULE_PREFLIGHT=${inspectionSummary(report.ruleDataBefore)}`,
  ];
  for (const repair of report.schemaBefore?.objects.filter((item) =>
    report.plannedRepairs.includes(item.object)) ?? []) {
    lines.push(`REPAIR=${JSON.stringify({
      object: repair.object,
      sourceMigration: `prisma/migrations/${repair.sourceMigration}/migration.sql`,
      ddlHash: repair.repairDdlHash,
    })}`);
  }
  const writesExecuted = report.schemaRepairApplied ||
    (report.dataAfter?.appliedItems.length ?? 0) > 0 ||
    (report.bootstrap?.rulesCreated ?? 0) > 0 ||
    (report.bootstrap?.versionsCreated ?? 0) > 0;
  lines.push(
    `WRITES_EXECUTED=${writesExecuted}`,
    `REPAIRED_OBJECTS=${JSON.stringify(report.repairedObjects)}`,
    `SCHEMA_AFTER_COUNTS=${JSON.stringify(classificationCounts(report.schemaAfter))}`,
    `DEMO_DATA_BOOTSTRAP=${report.dataAfter ? JSON.stringify({
      applied: report.dataAfter.appliedItems,
      missingAfter: report.dataAfter.missingAfter,
      unsafe: report.dataAfter.unsafeItems,
      complete: report.dataAfter.complete,
    }) : 'NOT_RUN'}`,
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

async function verifyDemoRules(prisma: PrismaService): Promise<DemoRuleVerification> {
  const codes = DEMO_EXECUTABLE_RULE_DEFINITIONS.map((definition) => definition.code);
  return prisma.runWithTenant({ tenantId: DEMO_RUN_TENANT_ID, role: 'service' }, async () => {
    const rules = await prisma.db.rule.findMany({
      where: { tenantId: DEMO_RUN_TENANT_ID, code: { in: codes }, deletedAt: null },
      select: { id: true, status: true },
    });
    const [versions, tenantRuleCount, tenantVersionCount] = await Promise.all([
      prisma.db.ruleVersion.count({ where: { ruleId: { in: rules.map((rule) => rule.id) }, version: 1 } }),
      prisma.db.rule.count({ where: { tenantId: DEMO_RUN_TENANT_ID, deletedAt: null } }),
      prisma.db.ruleVersion.count({ where: { rule: { tenantId: DEMO_RUN_TENANT_ID, deletedAt: null } } }),
    ]);
    return {
      canonicalRuleCount: rules.length,
      canonicalVersionCount: versions,
      executableRuleCount: rules.filter((rule) => rule.status === 'Active').length,
      tenantRuleCount,
      tenantVersionCount,
    };
  });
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
      snapshot.executable.some((rule) => codes.has(rule.code) && rule.id === version.ruleId)).length,
    brvrCount: snapshot.brvr.length,
  };
}

function parseArgs(argv: string[]): { apply: boolean; runE2e: boolean } {
  const allowed = new Set(['--apply', '--dry-run', '--run-e2e']);
  const unknown = argv.filter((arg) => !allowed.has(arg));
  if (unknown.length > 0) throw new Error('Unsupported remediation argument');
  if (argv.includes('--apply') && argv.includes('--dry-run')) {
    throw new Error('Conflicting remediation modes');
  }
  return { apply: argv.includes('--apply'), runE2e: argv.includes('--run-e2e') };
}

async function main(): Promise<void> {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    process.stdout.write('Usage: node dist/commands/remediate-live-demo.js [--dry-run | --apply] [--run-e2e]\nDefaults to dry-run. --help performs no database initialization.\n');
    return;
  }
  Logger.overrideLogger(false);
  const options = parseArgs(process.argv.slice(2));
  const prisma = new PrismaService(new ConfigService());
  const dataBootstrap = new LiveDemoDataBootstrap(prisma);
  const rulesBootstrap = new DemoRulesBootstrap(prisma);
  const auditSchema = async (canonicalExpression: string) => classifyLiveAuroraDrift(
    await readLiveAuroraCatalogSnapshot(prisma.raw), canonicalExpression,
  );

  try {
    const report = await runLiveDemoRemediation({
      ensureConnected: () => prisma.ensureConnected(),
      verifySources: async () => {
        if (process.env.PRODUCTION_FALLBACK_TENANT_ID !== DEMO_RUN_TENANT_ID) {
          throw new Error('PRODUCTION_FALLBACK_TENANT_ID is not the canonical demo tenant');
        }
        return verifyLiveAuroraAuthoritativeSources();
      },
      auditSchema,
      preflightData: () => inspectLiveDemoSeedRaw(prisma.raw),
      preflightRules: () => inspectLiveDemoRulesRaw(prisma.raw),
      applyTransaction: async (requestedRepairs, authority) => prisma.raw.$transaction(
        async (tx) => {
          await lockProvenanceBeforePreflight(tx, requestedRepairs);
          // Close the preflight/apply race by repeating every safety probe in
          // the serializable transaction before its first write.
          const schemaAtApply = classifyLiveAuroraDrift(
            await readLiveAuroraCatalogSnapshot(tx),
            authority.canonicalMeasuredMinutesExpression,
          );
          const planAtApply = buildLiveAuroraRepairPlan(schemaAtApply);
          if (planAtApply.unexpectedUnsafe.length > 0) {
            throw new Error('Schema became unsafe before apply');
          }
          const dataAtApply = await inspectLiveDemoSeedRaw(tx);
          const rulesAtApply = await inspectLiveDemoRulesRaw(tx);
          if (dataAtApply.unsafeItems.length > 0 || rulesAtApply.unsafeItems.length > 0) {
            throw new Error('Demo identity conflict detected before apply');
          }
          const requested = new Set(requestedRepairs.map((item) => item.object));
          const requestedBecameUnsafe = schemaAtApply.objects.some((item) =>
            requested.has(item.object) && item.classification === 'UNSAFE_REQUIRES_DATA_ACTION');
          if (requestedBecameUnsafe) throw new Error('Requested repair became unsafe before apply');
          const currentRepairs = planAtApply.repairs.filter((item) => requested.has(item.object));
          assertProvenanceConversionWasLocked(currentRepairs, requestedRepairs);
          await executeLiveAuroraSchemaRepairs(tx, currentRepairs);
          const schemaAfter = classifyLiveAuroraDrift(
            await readLiveAuroraCatalogSnapshot(tx),
            authority.canonicalMeasuredMinutesExpression,
          );
          if (!postcheckAcceptable(schemaAfter)) throw new Error('Schema postcheck failed');

          await prisma.applyTenantGuc(tx, { tenantId: DEMO_RUN_TENANT_ID, role: 'service' });
          return tenantAls.run(
            { tenantId: DEMO_RUN_TENANT_ID, role: 'service', tx },
            async () => {
              const dataAfter = await dataBootstrap.runInCurrentTransaction({ apply: true });
              if (!dataAfter.complete || dataAfter.unsafeItems.length > 0) {
                throw new Error('Demo data verification failed');
              }
              const bootstrap = await rulesBootstrap.runInCurrentTransaction({ apply: true });
              return {
                schemaAfter,
                repairedObjects: currentRepairs.map((item) => item.object),
                dataAfter,
                bootstrap,
              };
            },
          );
        },
        { maxWait: 10_000, timeout: 120_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
      verifyRules: () => verifyDemoRules(prisma),
      hydrateRules: () => hydrateDemoRules(prisma),
      runE2e: async () => {
        const { runLivePipelineE2e } = await import('./run-live-pipeline-e2e');
        await runLivePipelineE2e();
      },
    }, options);
    process.stdout.write(`${formatRemediationReport(report)}\n`);
    if (report.failureCode) process.exitCode = 1;
  } finally {
    await prisma.onModuleDestroy().catch(() => undefined);
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const safe = safeErrorMetadata(error);
    process.stderr.write('FAIL_STAGE=UNEXPECTED_OPERATIONAL_FAILURE\n');
    if (safe.safeErrorClass) process.stderr.write(`SAFE_ERROR_CLASS=${safe.safeErrorClass}\n`);
    if (safe.safeErrorCode) process.stderr.write(`SAFE_ERROR_CODE=${safe.safeErrorCode}\n`);
    process.exitCode = 1;
  });
}

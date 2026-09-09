import { Injectable, Logger, Optional, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isUuid, uuidFromSeed } from '../../common/tenancy/tenant-context';
import { InMemoryRulesStore } from './catalog';
import {
  RESOLUTION_CATEGORIES,
  toDateOnly,
  type BrvrRow,
  type DivergenceResolutionRow,
  type DivergenceRow,
  type ExecutableRule,
  type RegulatoryRow,
  type RuleVersionSnap,
} from './types';

function dateField(value: string | null): Date | null {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/**
 * Dual-write hydrate for Group K.
 * ponytail: in-memory snapshot is the evaluate hot path (catalogue is small);
 * upgrade to per-request Prisma reads if a tenant exceeds a few thousand rules.
 */
@Injectable()
export class RulesPrismaSync implements OnModuleInit {
  private readonly log = new Logger(RulesPrismaSync.name);
  private readonly hydratedTenants = new Set<string>();
  private readonly tenantHydrations = new Map<string, Promise<boolean>>();
  private globalHydrated = false;
  private globalHydration: Promise<boolean> | null = null;

  constructor(
    private readonly store: InMemoryRulesStore,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private get live(): boolean {
    return Boolean(this.prisma?.enabled);
  }

  async onModuleInit(): Promise<void> {
    if (!this.live) return;
    if (!(await this.waitForPrisma())) return;
    try {
      await this.seedCategories();
    } catch (err) {
      this.log.warn(`Resolution categories seed skipped: ${err instanceof Error ? err.message : err}`);
    }
    this.globalHydrated = false;
    await this.ensureGlobalHydrated();
  }

  /** Load global registers plus one tenant's FORCE-RLS registers. */
  async ensureTenantHydrated(tenantId: string): Promise<boolean> {
    if (!isUuid(tenantId)) {
      this.log.error(`Rules catalogue tenant hydrate rejected: invalid tenant id '${tenantId}'`);
      return false;
    }
    if (!(await this.waitForPrisma())) return false;

    await this.ensureGlobalHydrated();
    if (this.hydratedTenants.has(tenantId)) return true;

    const inFlight = this.tenantHydrations.get(tenantId);
    if (inFlight) return inFlight;
    const attempt = this.hydrateTenant(tenantId).finally(() => {
      this.tenantHydrations.delete(tenantId);
    });
    this.tenantHydrations.set(tenantId, attempt);
    return attempt;
  }

  private async waitForPrisma(): Promise<boolean> {
    if (!this.prisma?.ensureConnected) return true;
    const ready = await this.prisma.ensureConnected();
    if (!ready) {
      this.log.error('Rules catalogue hydration deferred: Prisma connection unavailable');
    }
    return ready;
  }

  private async ensureGlobalHydrated(): Promise<boolean> {
    if (this.globalHydrated) return true;
    if (this.globalHydration) return this.globalHydration;
    this.globalHydration = this.hydrateGlobal().finally(() => {
      this.globalHydration = null;
    });
    return this.globalHydration;
  }

  private async hydrateGlobal(): Promise<boolean> {
    const db = (this.prisma as unknown as { raw?: PrismaService['raw'] })?.raw ?? this.prisma!;
    const results = await Promise.all([
      this.loadSegment('regulatory_rule', async () => {
        const rows = await db.regulatoryRule.findMany();
        this.store.regulatory = rows.map((row) => ({
          id: row.id,
          key: row.key,
          category: row.category,
          title: row.title,
          shortLabel: row.shortLabel,
          citation: row.citation,
          summary: row.summary,
        }));
      }),
      this.loadSegment('brvr_rule', async () => {
        const rows = await db.brvrRule.findMany();
        this.store.brvr = rows.map((row) => ({
          id: row.id,
          eclVrId: row.eclVrId,
          object: row.object,
          element: row.element,
          rule: row.rule,
          transactions: asStringArray(row.transactions),
          local: row.local,
        }));
      }),
      this.loadSegment('resolution_category', async () => {
        const rows = await db.resolutionCategory.findMany();
        if (rows.length) {
          this.store.categories = rows.map((row) => ({
            key: row.key,
            label: row.label,
            rulesEngineChange: row.rulesEngineChange,
            sortOrder: row.sortOrder,
          }));
        }
      }),
    ]);
    this.globalHydrated = results.every(Boolean);
    return this.globalHydrated;
  }

  private async hydrateTenant(tenantId: string): Promise<boolean> {
    const results: boolean[] = [];

    results.push(await this.loadTenantSegment(tenantId, 'rule', async (db) => {
      const rows = await db.rule.findMany({ where: { tenantId, deletedAt: null } });
      this.store.replaceTenantRules(tenantId, 'rule', rows.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        code: row.code,
        kind: 'rule',
        source: row.source === 'Learned' ? 'Learned' : 'Medexa',
        payer: row.payer,
        workflowStep: row.workflowStep,
        scope: row.scope,
        condition: row.condition,
        handling: row.handling,
        provenance: row.provenance,
        status: row.status,
        addedFrom: row.addedFrom,
        effectiveFrom: row.effectiveFrom ? toDateOnly(row.effectiveFrom) : null,
        effectiveTo: row.effectiveTo ? toDateOnly(row.effectiveTo) : null,
        deletedAt: row.deletedAt,
        createdBy: row.createdBy,
        updatedBy: row.updatedBy,
      })));
    }));

    results.push(await this.loadTenantSegment(tenantId, 'admission_rule', async (db) => {
      const rows = await db.admissionRule.findMany({ where: { tenantId, deletedAt: null } });
      this.store.replaceTenantRules(tenantId, 'admission', rows.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        code: row.code,
        kind: 'admission',
        source: 'Medexa',
        payer: row.payer,
        workflowStep: '',
        scope: row.scope,
        condition: row.condition,
        handling: row.handling,
        provenance: row.provenance,
        status: row.status,
        addedFrom: row.addedFrom,
        effectiveFrom: null,
        effectiveTo: null,
        deletedAt: null,
        createdBy: row.createdBy,
        updatedBy: row.updatedBy,
      })));
    }));

    results.push(await this.loadTenantSegment(tenantId, 'rule_version', async (db) => {
      const rows = await db.ruleVersion.findMany({ where: { rule: { tenantId } } });
      this.store.replaceTenantVersions(tenantId, rows.map((row) => ({
        id: row.id,
        ruleId: row.ruleId,
        version: row.version,
        rulesetVersion: row.rulesetVersion,
        effectiveDate: toDateOnly(row.effectiveDate),
        effectiveTo: row.effectiveTo ? toDateOnly(row.effectiveTo) : null,
        condition: row.condition,
        outcome: row.outcome,
        reasonCode: row.reasonCode,
        text: row.text,
      })));
    }));

    results.push(await this.loadTenantSegment(tenantId, 'divergence', async (db) => {
      const rows = await db.divergence.findMany({ where: { tenantId } });
      this.store.replaceTenantDivergences(tenantId, rows.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        caseId: row.caseId,
        agent: row.agent,
        payer: row.payer,
        status: row.status,
      })));
    }));

    results.push(await this.loadTenantSegment(tenantId, 'divergence_resolution', async (db) => {
      const rows = await db.divergenceResolution.findMany({ where: { tenantId } });
      this.store.replaceTenantResolutions(tenantId, rows.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        divergenceId: row.divergenceId,
        categoryKey: row.category,
        notes: row.notes,
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId,
        resolvedBy: row.resolvedById,
      })));
    }));

    const complete = results.every(Boolean);
    if (complete) this.hydratedTenants.add(tenantId);
    return complete;
  }

  private async loadTenantSegment(
    tenantId: string,
    segment: string,
    load: (db: PrismaService['db']) => Promise<void>,
  ): Promise<boolean> {
    const prisma = this.prisma!;
    if (typeof prisma.runWithTenant === 'function') {
      return this.loadSegment(segment, () =>
        prisma.runWithTenant({ tenantId, role: 'service' }, () =>
          load((prisma as unknown as { db?: PrismaService['db'] }).db ?? prisma as unknown as PrismaService['db']),
        ),
      );
    }
    return this.loadSegment(segment, () =>
      load((prisma as unknown as { db?: PrismaService['db'] }).db ?? prisma as unknown as PrismaService['db']),
    );
  }

  private async loadSegment(segment: string, load: () => Promise<void>): Promise<boolean> {
    try {
      await load();
      return true;
    } catch (err) {
      this.log.error(
        `Rules catalogue segment '${segment}' failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async hydrate(): Promise<void> {
    await this.ensureGlobalHydrated();
  }


  async seedCategories(): Promise<void> {
    if (!this.live) return;
    const db = (this.prisma as unknown as { raw?: PrismaService['raw'] })?.raw ?? this.prisma!;
    const delegate = db.resolutionCategory ?? this.prisma!.resolutionCategory;
    if (!delegate?.upsert) return;
    for (const row of RESOLUTION_CATEGORIES) {
      await delegate.upsert({
        where: { key: row.key },
        create: {
          id: uuidFromSeed(`resolution-category:${row.key}`),
          key: row.key,
          label: row.label,
          rulesEngineChange: row.rulesEngineChange,
          sortOrder: row.sortOrder,
        },
        update: {
          label: row.label,
          rulesEngineChange: row.rulesEngineChange,
          sortOrder: row.sortOrder,
        },
      });
    }
  }

  async persistRule(rule: ExecutableRule): Promise<void> {
    if (!this.live || rule.kind !== 'rule') return;
    if (rule.tenantId && !isUuid(rule.tenantId)) return;
    await this.prisma!.rule.upsert({
      where: { id: rule.id },
      create: {
        id: rule.id,
        tenantId: rule.tenantId,
        code: rule.code,
        source: rule.source,
        payer: rule.payer,
        workflowStep: rule.workflowStep,
        scope: rule.scope,
        condition: rule.condition,
        handling: rule.handling,
        provenance: rule.provenance,
        status: rule.status,
        addedFrom: rule.addedFrom,
        effectiveFrom: dateField(rule.effectiveFrom),
        effectiveTo: dateField(rule.effectiveTo),
        createdBy: rule.createdBy,
        updatedBy: rule.updatedBy,
      },
      update: {
        payer: rule.payer,
        workflowStep: rule.workflowStep,
        scope: rule.scope,
        condition: rule.condition,
        handling: rule.handling,
        provenance: rule.provenance,
        status: rule.status,
        addedFrom: rule.addedFrom,
        effectiveFrom: dateField(rule.effectiveFrom),
        effectiveTo: dateField(rule.effectiveTo),
        updatedBy: rule.updatedBy,
        source: rule.source,
      },
    });
  }

  async persistVersion(version: RuleVersionSnap): Promise<void> {
    if (!this.live) return;
    await this.prisma!.ruleVersion.upsert({
      where: { id: version.id },
      create: {
        id: version.id,
        ruleId: version.ruleId,
        version: version.version,
        rulesetVersion: version.rulesetVersion,
        effectiveDate: dateField(version.effectiveDate)!,
        effectiveTo: dateField(version.effectiveTo),
        condition: version.condition,
        outcome: version.outcome,
        reasonCode: version.reasonCode,
        text: version.text,
        publishedAt: dateField(version.effectiveDate) ?? new Date(),
        publishedBy: 'rules-engine-sync',
      },
      update: {
        effectiveTo: dateField(version.effectiveTo),
      },
    });
  }

  async persistBrvr(row: BrvrRow): Promise<void> {
    if (!this.live) return;
    const existing = await this.prisma!.brvrRule.findUnique({ where: { eclVrId: row.eclVrId } });
    if (existing && !existing.local && !row.local) return;
    await this.prisma!.brvrRule.upsert({
      where: { eclVrId: row.eclVrId },
      create: {
        id: row.id,
        eclVrId: row.eclVrId,
        object: row.object,
        element: row.element,
        rule: row.rule,
        transactions: row.transactions,
        local: row.local,
      },
      update: existing && !existing.local && !row.local
        ? {}
        : {
            object: row.object,
            element: row.element,
            rule: row.rule,
            transactions: row.transactions,
            local: row.local,
          },
    });
  }

  async persistRegulatory(row: RegulatoryRow): Promise<void> {
    if (!this.live) return;
    await this.prisma!.regulatoryRule.upsert({
      where: { key: row.key },
      create: {
        id: row.id,
        key: row.key,
        category: row.category,
        title: row.title,
        shortLabel: row.shortLabel,
        citation: row.citation,
        summary: row.summary,
        fullText: row.summary || row.citation,
      },
      update: {
        category: row.category,
        title: row.title,
        shortLabel: row.shortLabel,
        citation: row.citation,
        summary: row.summary,
        fullText: row.summary || row.citation,
      },
    });
  }

  async persistDivergence(row: DivergenceRow): Promise<void> {
    if (!this.live) return;
    // Schema requires caseId + shadowComparisonId; in-memory DivergenceRow has neither reliably.
    if (!isUuid(row.tenantId) || !row.caseId || !isUuid(row.caseId)) return;
    this.log.debug(
      `persistDivergence skipped for ${row.id} (shadowComparisonId required by Prisma Divergence)`,
    );
  }

  async persistResolution(row: DivergenceResolutionRow): Promise<void> {
    if (!this.live) return;
    if (!isUuid(row.tenantId) || !isUuid(row.resolvedBy)) return;
    await this.prisma!.divergenceResolution.upsert({
      where: { id: row.id },
      create: {
        id: row.id,
        tenantId: row.tenantId,
        divergenceId: row.divergenceId,
        category: row.categoryKey,
        notes: row.notes,
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId ?? undefined,
        resolvedById: row.resolvedBy,
      },
      update: {
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId ?? undefined,
        notes: row.notes,
      },
    });
  }

  async persistLayerResults(
    tenantId: string | null,
    caseId: string | null,
    asOf: string,
    layers: Array<{ layer: string; outcome: string; citations: Array<{ ruleId: string | null }> }>,
  ): Promise<void> {
    // RuleLayerResult is auth-request scoped (authorizationRequestId + ruleId required).
    // Group K evaluate passes case-level layers without an auth request — skip DB write.
    void tenantId;
    void caseId;
    void asOf;
    void layers;
    if (!this.live) return;
    this.log.debug('persistLayerResults skipped (RuleLayerResult requires authorizationRequestId)');
  }
}

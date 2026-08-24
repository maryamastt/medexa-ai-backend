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

  constructor(
    private readonly store: InMemoryRulesStore,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private get live(): boolean {
    return Boolean(this.prisma?.enabled);
  }

  async onModuleInit(): Promise<void> {
    if (!this.live) return;
    try {
      await this.seedCategories();
      await this.hydrate();
    } catch (err) {
      this.log.warn(`Rules catalogue hydrate skipped: ${err instanceof Error ? err.message : err}`);
    }
  }

  async hydrate(): Promise<void> {
    const db = this.prisma!;
    const [rules, admission, versions, regulatory, brvr, categories, divergences, resolutions] =
      await Promise.all([
        db.rule.findMany({ where: { deletedAt: null } }),
        db.admissionRule.findMany(),
        db.ruleVersion.findMany(),
        db.regulatoryRule.findMany(),
        db.brvrRule.findMany(),
        db.resolutionCategory.findMany(),
        db.divergence.findMany(),
        db.divergenceResolution.findMany(),
      ]);
    this.store.reset();
    if (categories.length) {
      this.store.categories = categories.map((c) => ({
        key: c.key,
        label: c.label,
        rulesEngineChange: c.rulesEngineChange,
        sortOrder: c.sortOrder,
      }));
    }
    for (const row of rules) {
      this.store.saveRule({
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
      });
    }
    for (const row of admission) {
      this.store.saveRule({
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
      });
    }
    for (const row of versions) {
      this.store.saveVersion({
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
      });
    }
    for (const row of regulatory) {
      this.store.saveRegulatory({
        id: row.id,
        key: row.key,
        category: row.category,
        title: row.title,
        shortLabel: row.shortLabel,
        citation: row.citation,
        summary: row.summary,
      });
    }
    for (const row of brvr) {
      this.store.brvr.push({
        id: row.id,
        eclVrId: row.eclVrId,
        object: row.object,
        element: row.element,
        rule: row.rule,
        transactions: asStringArray(row.transactions),
        local: row.local,
      });
    }
    for (const row of divergences) {
      this.store.saveDivergence({
        id: row.id,
        tenantId: row.tenantId,
        caseId: row.caseId,
        agent: row.agent,
        payer: row.payer,
        status: row.status,
      });
    }
    for (const row of resolutions) {
      this.store.saveResolution({
        id: row.id,
        tenantId: row.tenantId,
        divergenceId: row.divergenceId,
        categoryKey: row.categoryKey,
        notes: row.notes,
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId,
        resolvedBy: row.resolvedBy,
      });
    }
  }

  async seedCategories(): Promise<void> {
    if (!this.live) return;
    for (const row of RESOLUTION_CATEGORIES) {
      await this.prisma!.resolutionCategory.upsert({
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
      },
      update: {
        category: row.category,
        title: row.title,
        shortLabel: row.shortLabel,
        citation: row.citation,
        summary: row.summary,
      },
    });
  }

  async persistDivergence(row: DivergenceRow): Promise<void> {
    if (!this.live) return;
    if (!isUuid(row.tenantId)) return;
    await this.prisma!.divergence.upsert({
      where: { id: row.id },
      create: {
        id: row.id,
        tenantId: row.tenantId,
        caseId: row.caseId && isUuid(row.caseId) ? row.caseId : null,
        agent: row.agent,
        payer: row.payer,
        status: row.status,
        detectedAt: new Date(),
      },
      update: { status: row.status, payer: row.payer },
    });
  }

  async persistResolution(row: DivergenceResolutionRow): Promise<void> {
    if (!this.live) return;
    if (!isUuid(row.tenantId)) return;
    await this.prisma!.divergenceResolution.upsert({
      where: { id: row.id },
      create: {
        id: row.id,
        tenantId: row.tenantId,
        divergenceId: row.divergenceId,
        categoryKey: row.categoryKey,
        notes: row.notes,
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId,
        resolvedBy: row.resolvedBy,
      },
      update: {
        rulesEngineChange: row.rulesEngineChange,
        createdRuleId: row.createdRuleId,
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
    if (!this.live || !tenantId || !isUuid(tenantId)) return;
    for (const layer of layers) {
      const ruleId = layer.citations.find((c) => c.ruleId)?.ruleId ?? null;
      await this.prisma!.ruleLayerResult.create({
        data: {
          tenantId,
          caseId,
          layer: layer.layer,
          outcome: layer.outcome,
          ruleId,
          asOf: dateField(asOf)!,
        },
      });
    }
  }
}

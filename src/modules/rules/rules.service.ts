import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { RuleConflictError } from '../../infrastructure/rules-engine/conflict-detector';
import { RulesEvaluator } from '../../infrastructure/rules-engine/rules.evaluator';
import type { ScoreableRule } from '../../infrastructure/rules-engine/types';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  RuleLayerOutcome,
  RuleSource,
  RuleStatus,
} from './constants/rule-enums';
import { isRulesEngineChangeCategory } from './constants/resolution-categories';
import {
  CreateRuleDto,
  EvaluateRulesDto,
  PromoteLearnedRuleDto,
  PublishVersionDto,
  RetireRuleDto,
} from './dto/rules.dto';
import { serializeBrvr, serializeRule } from './serializers/rule.serializer';

@Injectable()
export class RulesService {
  constructor(
    private readonly evaluator: RulesEvaluator,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  status() {
    return {
      module: 'rules',
      status: 'ready',
      group: 'K',
      capabilities: [
        'list',
        'get',
        'create',
        'publishVersion',
        'retire',
        'evaluate',
        'conflicts',
        'brvr',
        'promoteLearned',
      ],
    };
  }

  private requireDb(): PrismaService {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    return this.prisma;
  }

  async list(filters: {
    status?: string;
    source?: string;
    workflowStep?: string;
    payer?: string;
    q?: string;
  }) {
    const db = this.requireDb();
    const rows = await db.raw.rule.findMany({
      where: {
        deletedAt: null,
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.source ? { source: filters.source } : {}),
        ...(filters.workflowStep ? { workflowStep: filters.workflowStep } : {}),
        ...(filters.payer
          ? { OR: [{ payer: filters.payer }, { payer: null }, { payer: '' }] }
          : {}),
        ...(filters.q
          ? {
              OR: [
                { code: { contains: filters.q, mode: 'insensitive' } },
                { scope: { contains: filters.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
      orderBy: { code: 'asc' },
      take: 200,
    });
    return rows.map(serializeRule);
  }

  async get(ruleId: string) {
    const db = this.requireDb();
    const row = await db.raw.rule.findFirst({
      where: { id: ruleId, deletedAt: null },
      include: { versions: { orderBy: { version: 'desc' } } },
    });
    if (!row) throw new NotFoundException(`Rule ${ruleId} not found`);
    return serializeRule(row);
  }

  async versions(ruleId: string) {
    const db = this.requireDb();
    const rows = await db.raw.ruleVersion.findMany({
      where: { ruleId },
      orderBy: { version: 'desc' },
    });
    return rows;
  }

  async create(dto: CreateRuleDto, actor: string, tenantId?: string | null) {
    const db = this.requireDb();
    const source = dto.source === RuleSource.LEARNED ? RuleSource.LEARNED : RuleSource.MEDEXA;
    if (source === RuleSource.LEARNED) {
      throw new UnprocessableEntityException(
        'Learned rules must be created via promote from a divergence resolution',
      );
    }

    try {
      this.evaluator.validate(dto.condition ?? '');
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }

    const proposed = this.toScoreable({
      id: '00000000-0000-0000-0000-000000000000',
      code: dto.code,
      source,
      tenantId: tenantId ?? null,
      payer: dto.selector.payerId ?? null,
      workflowStep: dto.selector.workflowStep,
      scope: dto.scope ?? dto.code,
      condition: dto.condition ?? '',
      handling: dto.handling,
      status: RuleStatus.ACTIVE,
      procedureCodes: dto.selector.procedureCodes ?? [],
      encounterClass: dto.selector.encounterClass ?? null,
      facilityId: dto.selector.facilityId ?? null,
      effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : null,
      effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
    });

    await this.assertNoConflicts(proposed);

    const created = await db.raw.rule.create({
      data: {
        tenantId: tenantId ?? null,
        code: dto.code,
        source,
        payer: dto.selector.payerId || null,
        workflowStep: dto.selector.workflowStep,
        scope: dto.scope ?? dto.code,
        condition: dto.condition ?? '',
        handling: dto.handling,
        provenance: dto.provenance ?? 'Medexa business rule',
        status: RuleStatus.ACTIVE,
        procedureCodes: dto.selector.procedureCodes ?? [],
        encounterClass: dto.selector.encounterClass ?? null,
        facilityId: dto.selector.facilityId ?? null,
        effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : null,
        effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
        createdBy: actor,
        updatedBy: actor,
        versions: {
          create: {
            version: 1,
            rulesetVersion: `rs-${new Date().toISOString().slice(0, 10)}`,
            effectiveDate: dto.effectiveFrom
              ? new Date(dto.effectiveFrom)
              : new Date(),
            effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
            condition: dto.condition ?? '',
            outcome: dto.outcome ?? RuleLayerOutcome.FAIL,
            reasonCode: dto.reasonCode ?? dto.code,
            text: dto.text ?? dto.handling,
            publishedBy: actor,
          },
        },
      },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });

    return serializeRule(created);
  }

  async publishVersion(ruleId: string, dto: PublishVersionDto, actor: string) {
    const db = this.requireDb();
    const rule = await db.raw.rule.findFirst({
      where: { id: ruleId, deletedAt: null },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!rule) throw new NotFoundException(`Rule ${ruleId} not found`);
    if (rule.status === RuleStatus.RETIRED) {
      throw new UnprocessableEntityException('Cannot version a retired rule');
    }

    const condition = dto.condition ?? rule.condition;
    try {
      this.evaluator.validate(condition);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }

    const nextVersion = (rule.versions[0]?.version ?? 0) + 1;
    const effectiveFrom = new Date(dto.effectiveFrom);

    // Close previous version at the new effectiveFrom (append-only edit path).
    if (rule.versions[0] && !rule.versions[0].effectiveTo) {
      await db.raw.ruleVersion.update({
        where: { id: rule.versions[0].id },
        data: { effectiveTo: effectiveFrom },
      });
    }

    await db.raw.rule.update({
      where: { id: ruleId },
      data: {
        condition,
        handling: dto.handling ?? rule.handling,
        updatedBy: actor,
      },
    });

    const version = await db.raw.ruleVersion.create({
      data: {
        ruleId,
        version: nextVersion,
        rulesetVersion: dto.rulesetVersion ?? `rs-${effectiveFrom.toISOString().slice(0, 10)}`,
        effectiveDate: effectiveFrom,
        effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
        condition,
        outcome: dto.outcome,
        reasonCode: dto.reasonCode ?? rule.code,
        text: dto.text ?? rule.handling,
        publishedBy: actor,
      },
    });

    return version;
  }

  async retire(ruleId: string, dto: RetireRuleDto, actor: string) {
    const db = this.requireDb();
    const rule = await db.raw.rule.findFirst({ where: { id: ruleId, deletedAt: null } });
    if (!rule) throw new NotFoundException(`Rule ${ruleId} not found`);

    const updated = await db.raw.rule.update({
      where: { id: ruleId },
      data: {
        status: RuleStatus.RETIRED,
        effectiveTo: new Date(dto.effectiveTo),
        updatedBy: actor,
        provenance: dto.reason
          ? `${rule.provenance}\nRetired: ${dto.reason}`
          : rule.provenance,
      },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    return serializeRule(updated);
  }

  async evaluate(dto: EvaluateRulesDto) {
    const result = await this.evaluator.evaluate({
      workflowStep: dto.workflowStep,
      tenantId: dto.tenantId,
      payer: dto.payer,
      procedureCode: dto.procedureCode,
      encounterClass: dto.encounterClass,
      facilityId: dto.facilityId,
      facts: dto.facts ?? {},
      asOf: dto.asOfDate ? new Date(dto.asOfDate) : new Date(),
    });
    return {
      outcome: result.outcome,
      asOf: result.asOf,
      needsEscalation: result.needsEscalation,
      decisions: result.decisions,
      conflicts: result.conflicts,
      skipped: result.skipped,
      matches: result.matches.map((m) => ({
        code: m.rule.code,
        specificity: m.specificity,
        outcome: m.outcome,
        handling: m.rule.handling,
        source: m.rule.source,
      })),
    };
  }

  async listConflicts(workflowStep?: string) {
    const db = this.requireDb();
    const rows = await db.raw.rule.findMany({
      where: {
        status: RuleStatus.ACTIVE,
        deletedAt: null,
        ...(workflowStep ? { workflowStep } : {}),
      },
    });
    const scoreable = rows.map((r) => this.toScoreable(r));
    return this.evaluator.auditConflicts(scoreable);
  }

  async listBrvr() {
    const db = this.requireDb();
    const rows = await db.raw.brvrRule.findMany({ orderBy: { eclVrId: 'asc' } });
    return rows.map(serializeBrvr);
  }

  /**
   * WP-106 — mint a Learned rule in UNDER_REVIEW quarantine.
   * Only agent-gap / new-payer-rule categories may mint.
   */
  async promoteLearned(dto: PromoteLearnedRuleDto, actor: string) {
    const db = this.requireDb();
    const resolution = await db.raw.divergenceResolution.findUnique({
      where: { id: dto.divergenceResolutionId },
      include: { resolutionCategory: true, divergence: true },
    });
    if (!resolution) {
      throw new NotFoundException('Divergence resolution not found');
    }
    if (resolution.createdRuleId) {
      const existing = await this.get(resolution.createdRuleId);
      return { created: false, rule: existing };
    }
    const categoryKey = resolution.resolutionCategory.key;
    if (
      !resolution.resolutionCategory.rulesEngineChange &&
      !isRulesEngineChangeCategory(categoryKey)
    ) {
      throw new UnprocessableEntityException(
        `category '${categoryKey}' is not flagged rules_engine_change`,
      );
    }

    const draft = dto.draft;
    try {
      this.evaluator.validate(draft.condition ?? '');
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }

    const proposed = this.toScoreable({
      id: '00000000-0000-0000-0000-000000000000',
      code: draft.code,
      source: RuleSource.LEARNED,
      tenantId: resolution.tenantId,
      payer: draft.selector.payerId ?? resolution.divergence.payer,
      workflowStep: draft.selector.workflowStep,
      scope: draft.scope ?? draft.code,
      condition: draft.condition ?? '',
      handling: draft.handling,
      status: RuleStatus.UNDER_REVIEW,
      procedureCodes: draft.selector.procedureCodes ?? [],
      encounterClass: draft.selector.encounterClass ?? null,
      facilityId: draft.selector.facilityId ?? null,
      effectiveFrom: draft.effectiveFrom ? new Date(draft.effectiveFrom) : null,
      effectiveTo: draft.effectiveTo ? new Date(draft.effectiveTo) : null,
    });

    // Conflict check against Active rules — quarantine still must not contradict them.
    await this.assertNoConflicts({ ...proposed, status: RuleStatus.ACTIVE });

    const created = await db.raw.$transaction(async (tx) => {
      const rule = await tx.rule.create({
        data: {
          tenantId: resolution.tenantId,
          code: draft.code,
          source: RuleSource.LEARNED,
          payer: draft.selector.payerId ?? resolution.divergence.payer,
          workflowStep: draft.selector.workflowStep,
          scope: draft.scope ?? draft.code,
          condition: draft.condition ?? '',
          handling: draft.handling,
          provenance: `WP-106 learned. divergence=${resolution.divergenceId} resolution=${resolution.id}`,
          status: RuleStatus.UNDER_REVIEW,
          addedFrom: String(resolution.divergenceId),
          procedureCodes: draft.selector.procedureCodes ?? [],
          encounterClass: draft.selector.encounterClass ?? null,
          facilityId: draft.selector.facilityId ?? null,
          effectiveFrom: draft.effectiveFrom ? new Date(draft.effectiveFrom) : null,
          createdBy: actor,
          updatedBy: actor,
          versions: {
            create: {
              version: 1,
              rulesetVersion: `learned-${new Date().toISOString().slice(0, 10)}`,
              effectiveDate: new Date(),
              condition: draft.condition ?? '',
              outcome: draft.outcome ?? RuleLayerOutcome.FAIL,
              reasonCode: draft.reasonCode ?? draft.code,
              text: draft.text ?? draft.handling,
              publishedBy: actor,
            },
          },
        },
        include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
      });

      await tx.divergenceResolution.update({
        where: { id: resolution.id },
        data: { createdRuleId: rule.id, rulesEngineChange: true },
      });

      return rule;
    });

    return { created: true, rule: serializeRule(created) };
  }

  /** Human checkpoint: UNDER_REVIEW → Active after conflict re-check. */
  async activateLearned(ruleId: string, actor: string) {
    const db = this.requireDb();
    const rule = await db.raw.rule.findFirst({ where: { id: ruleId, deletedAt: null } });
    if (!rule) throw new NotFoundException(`Rule ${ruleId} not found`);
    if (rule.status === RuleStatus.ACTIVE) return serializeRule({ ...rule, versions: [] });
    if (rule.status !== RuleStatus.UNDER_REVIEW) {
      throw new UnprocessableEntityException(
        `Only Under review rules can activate (got ${rule.status})`,
      );
    }

    await this.assertNoConflicts(this.toScoreable({ ...rule, status: RuleStatus.ACTIVE }));

    const updated = await db.raw.rule.update({
      where: { id: ruleId },
      data: { status: RuleStatus.ACTIVE, updatedBy: actor },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    return serializeRule(updated);
  }

  private async assertNoConflicts(proposed: ScoreableRule) {
    if (!this.prisma?.enabled) return;
    const siblings = await this.prisma.raw.rule.findMany({
      where: {
        status: RuleStatus.ACTIVE,
        deletedAt: null,
        workflowStep: proposed.workflowStep,
        NOT: { code: proposed.code },
      },
    });
    const conflicts = this.evaluator.conflictsFor(
      proposed,
      siblings.map((s) => this.toScoreable(s)),
    );
    if (conflicts.length) {
      throw new ConflictException({
        code: 'RULE_CONFLICT',
        detail: new RuleConflictError(conflicts).message,
        conflicts,
      });
    }
  }

  private toScoreable(rule: {
    id: string;
    code: string;
    source: string;
    tenantId?: string | null;
    payer?: string | null;
    workflowStep: string;
    scope: string;
    condition: string;
    handling: string;
    status: string;
    procedureCodes?: string[];
    encounterClass?: string | null;
    facilityId?: string | null;
    effectiveFrom?: Date | null;
    effectiveTo?: Date | null;
    deletedAt?: Date | null;
  }): ScoreableRule {
    return {
      id: rule.id,
      code: rule.code,
      source: rule.source,
      tenantId: rule.tenantId,
      payer: rule.payer,
      workflowStep: rule.workflowStep,
      scope: rule.scope,
      condition: rule.condition,
      handling: rule.handling,
      status: rule.status,
      procedureCodes: rule.procedureCodes ?? [],
      encounterClass: rule.encounterClass,
      facilityId: rule.facilityId,
      effectiveFrom: rule.effectiveFrom,
      effectiveTo: rule.effectiveTo,
      deletedAt: rule.deletedAt,
    };
  }
}

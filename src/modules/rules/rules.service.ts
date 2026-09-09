import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RULES_CATALOG, type RulesCatalog, newRuleId } from '../../infrastructure/rules-engine/catalog';
import { assertValidCondition } from '../../infrastructure/rules-engine/conditions';
import { auditRuleset, describeConflict, RuleConflictError, validateNoConflicts } from '../../infrastructure/rules-engine/conflicts';
import {
  activateLearnedRule,
  DraftInvalid,
  NotRulesEngineChange,
  promoteDivergenceResolution,
  PromotionError,
} from '../../infrastructure/rules-engine/learned';
import { RulesPrismaSync } from '../../infrastructure/rules-engine/prisma-sync';
import { RulesEvaluator } from '../../infrastructure/rules-engine/rules.evaluator';
import {
  LAYER_OUTCOME,
  RULE_SOURCES,
  RULE_STATUS,
  normalizeWorkflowStep,
  toDateOnly,
  type ExecutableRule,
} from '../../infrastructure/rules-engine/types';
import type {
  EvaluateRulesDto,
  ImportBrvrDto,
  PromoteLearnedDto,
  PublishRuleDto,
  ResolveDivergenceDto,
} from './dto/rules.dto';

function outcomeFromHandling(handling: string, explicit?: string): string {
  if (explicit) return explicit;
  const h = handling.toLowerCase();
  if (/\b(fail|deny|block|reject)\b/.test(h)) return LAYER_OUTCOME.FAIL;
  if (/\b(warn|flag|review)\b/.test(h)) return LAYER_OUTCOME.WARNING;
  return LAYER_OUTCOME.PASS;
}

function yesterday(iso: string): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class RulesService {
  constructor(
    @Inject(RULES_CATALOG) private readonly catalog: RulesCatalog,
    private readonly evaluator: RulesEvaluator,
    private readonly sync: RulesPrismaSync,
  ) {}

  status() {
    return {
      module: 'rules',
      status: 'ready',
      registers: {
        executable: ['rule (Medexa|Learned)', 'admission_rule'],
        citation: ['regulatory_rule', 'brvr_rule'],
      },
      workflowSteps: ['Eligibility', 'Pre-Authorization'],
      recon: 'WP-79ΓÇô86 arithmetic only ΓÇö Group K evaluate is not used for line status',
    };
  }

  list(tenantId?: string | null, workflowStep?: string) {
    const step = normalizeWorkflowStep(workflowStep) ?? workflowStep;
    return this.catalog.listRules({ tenantId: tenantId ?? undefined, workflowStep: step }).map(this.toDto);
  }

  get(id: string) {
    const rule = this.catalog.getRule(id);
    if (!rule) throw new NotFoundException('Rule not found');
    return this.toDto(rule);
  }

  versions(id: string) {
    this.get(id);
    return this.catalog.listVersions(id);
  }

  async publish(dto: PublishRuleDto, tenantId: string | null, actor: string) {
    if (dto.source && dto.source.toUpperCase() === 'BRVR') {
      throw new UnprocessableEntityException('source BRVR cannot be authored here; use GET/POST /v1/brvr import');
    }
    try {
      assertValidCondition(dto.condition ?? '');
    } catch (err) {
      throw new UnprocessableEntityException(err instanceof Error ? err.message : String(err));
    }
    const step = normalizeWorkflowStep(dto.workflowStep) ?? dto.workflowStep;
    const existing = this.catalog.findRuleByCode(tenantId, dto.code);
    const rule: ExecutableRule = existing
      ? { ...existing }
      : {
          id: newRuleId(),
          tenantId,
          code: dto.code,
          kind: 'rule',
          source: RULE_SOURCES.MEDEXA,
          payer: dto.payer || null,
          workflowStep: step,
          scope: dto.scope ?? '',
          condition: dto.condition ?? '',
          handling: dto.handling,
          provenance: dto.provenance || 'Medexa business rule',
          status: RULE_STATUS.ACTIVE,
          addedFrom: null,
          effectiveFrom: dto.effectiveFrom ?? toDateOnly(new Date()),
          effectiveTo: dto.effectiveTo ?? null,
          deletedAt: null,
          createdBy: actor,
          updatedBy: actor,
        };
    rule.workflowStep = step;
    rule.scope = dto.scope ?? rule.scope;
    rule.condition = dto.condition ?? '';
    rule.handling = dto.handling;
    rule.payer = dto.payer || null;
    rule.provenance = dto.provenance || rule.provenance || 'Medexa business rule';
    rule.source = RULE_SOURCES.MEDEXA;
    rule.status = RULE_STATUS.ACTIVE;
    rule.effectiveFrom = dto.effectiveFrom ?? rule.effectiveFrom ?? toDateOnly(new Date());
    rule.effectiveTo = dto.effectiveTo ?? rule.effectiveTo;
    rule.updatedBy = actor;
    try {
      validateNoConflicts(rule, this.catalog.snapshot().executable);
    } catch (err) {
      if (err instanceof RuleConflictError) {
        throw new ConflictException({
          message: err.message,
          conflicts: err.conflicts.map(describeConflict),
        });
      }
      throw err;
    }
    this.catalog.saveRule(rule);
    await this.sync.persistRule(rule);

    const prior = this.catalog.listVersions(rule.id);
    const nextVersion = (prior[0]?.version ?? 0) + 1;
    const effectiveDate = rule.effectiveFrom || toDateOnly(new Date());
    if (prior[0] && !prior[0].effectiveTo) {
      prior[0].effectiveTo = yesterday(effectiveDate);
      await this.sync.persistVersion(prior[0]);
    }
    const version = {
      id: randomUUID(),
      ruleId: rule.id,
      version: nextVersion,
      rulesetVersion: `${rule.code}.v${nextVersion}`,
      effectiveDate,
      effectiveTo: rule.effectiveTo,
      condition: rule.condition,
      outcome: outcomeFromHandling(rule.handling, dto.outcome),
      reasonCode: dto.reasonCode ?? '',
      text: rule.handling,
    };
    this.catalog.saveVersion(version);
    await this.sync.persistVersion(version);
    return { rule: this.toDto(rule), created: !existing, version };
  }

  async retire(id: string, actor: string) {
    const rule = this.catalog.getRule(id);
    if (!rule) throw new NotFoundException('Rule not found');
    rule.status = RULE_STATUS.RETIRED;
    rule.effectiveTo = toDateOnly(new Date());
    rule.updatedBy = actor;
    this.catalog.saveRule(rule);
    await this.sync.persistRule(rule);
    return this.toDto(rule);
  }

  async activate(id: string, actor: string) {
    try {
      const rule = activateLearnedRule(this.catalog, id, actor);
      await this.sync.persistRule(rule);
      if (this.catalog.listVersions(rule.id).length === 0) {
        const version = {
          id: randomUUID(),
          ruleId: rule.id,
          version: 1,
          rulesetVersion: `${rule.code}.v1`,
          effectiveDate: rule.effectiveFrom || toDateOnly(new Date()),
          effectiveTo: rule.effectiveTo,
          condition: rule.condition,
          outcome: outcomeFromHandling(rule.handling),
          reasonCode: '',
          text: rule.handling,
        };
        this.catalog.saveVersion(version);
        await this.sync.persistVersion(version);
      }
      return this.toDto(rule);
    } catch (err) {
      this.rethrowLearned(err);
    }
  }

  async evaluate(dto: EvaluateRulesDto, tenantId: string | null) {
    const result = await this.evaluator.evaluate({
      workflowStep: dto.workflowStep,
      ruleSetKey: dto.ruleSetKey,
      tenantId,
      payer: dto.payer,
      facts: dto.facts ?? {},
      asOf: dto.asOf,
      includeAdmission: dto.includeAdmission,
    });
    if (dto.caseId) {
      await this.sync.persistLayerResults(tenantId, dto.caseId, result.asOf, result.evaluation.layers);
    }
    return {
      outcome: result.layerOutcome,
      decision: result.outcome,
      asOf: result.asOf,
      layers: result.evaluation.layers,
      citations: result.evaluation.layers.flatMap((l) => l.citations),
      skipped: result.evaluation.layers.flatMap((l) => l.skipped),
      needsEscalation: result.evaluation.layers.some((l) => l.escalate),
      deterministic: true as const,
    };
  }

  conflicts(tenantId?: string | null) {
    return auditRuleset(this.catalog.snapshot().executable, tenantId).map((c) => ({
      codes: [c.left.code, c.right.code],
      detail: describeConflict(c),
      overlapStart: c.overlapStart,
      overlapEnd: c.overlapEnd,
    }));
  }

  async promote(dto: PromoteLearnedDto, actor: string) {
    const resolution = this.catalog.getResolution(dto.resolutionId);
    if (!resolution) throw new NotFoundException('Divergence resolution not found');
    try {
      const result = promoteDivergenceResolution(this.catalog, resolution, {
        code: dto.draft.code,
        workflowStep: normalizeWorkflowStep(dto.draft.workflowStep) ?? dto.draft.workflowStep,
        scope: dto.draft.scope ?? '',
        condition: dto.draft.condition ?? '',
        handling: dto.draft.handling,
        payer: dto.draft.payer,
        effectiveFrom: dto.draft.effectiveFrom,
      }, actor);
      await this.sync.persistRule(result.rule);
      const updated = this.catalog.getResolution(resolution.id)!;
      await this.sync.persistResolution(updated);
      return { rule: this.toDto(result.rule), created: result.created };
    } catch (err) {
      this.rethrowLearned(err);
    }
  }

  async resolveDivergence(dto: ResolveDivergenceDto, actor: string) {
    const category = this.catalog.getCategory(dto.categoryKey);
    if (!category) throw new UnprocessableEntityException(`unknown resolution category '${dto.categoryKey}'`);
    const divergence = {
      id: randomUUID(),
      tenantId: dto.tenantId,
      caseId: dto.caseId ?? null,
      agent: dto.agent,
      payer: dto.payer,
      status: 'RESOLVED',
    };
    const resolution = {
      id: randomUUID(),
      tenantId: dto.tenantId,
      divergenceId: divergence.id,
      categoryKey: dto.categoryKey,
      notes: dto.notes ?? '',
      rulesEngineChange: category.rulesEngineChange,
      createdRuleId: null as string | null,
      resolvedBy: actor,
    };
    this.catalog.saveDivergence(divergence);
    this.catalog.saveResolution(resolution);
    await this.sync.persistDivergence(divergence);
    await this.sync.persistResolution(resolution);
    return { divergence, resolution, mintsRule: category.rulesEngineChange };
  }

  listBrvr() {
    return this.catalog.listBrvr();
  }

  async importBrvr(dto: ImportBrvrDto) {
    const results = [];
    for (const entry of dto.entries) {
      const saved = this.catalog.saveBrvr({
        id: randomUUID(),
        eclVrId: entry.eclVrId,
        object: entry.object,
        element: entry.element,
        rule: entry.rule,
        transactions: entry.transactions,
        local: entry.local ?? false,
      });
      await this.sync.persistBrvr(saved.row);
      results.push(saved);
    }
    return { imported: results.length, skippedOfficial: results.filter((r) => r.skippedOfficial).length };
  }

  categories() {
    return this.catalog.listCategories();
  }

  private rethrowLearned(err: unknown): never {
    if (err instanceof RuleConflictError) {
      throw new ConflictException({ message: err.message, conflicts: err.conflicts.map(describeConflict) });
    }
    if (err instanceof NotRulesEngineChange || err instanceof DraftInvalid || err instanceof PromotionError) {
      throw new UnprocessableEntityException(err.message);
    }
    throw err;
  }

  private toDto(rule: ExecutableRule) {
    return {
      id: rule.id,
      code: rule.code,
      source: rule.source,
      kind: rule.kind,
      payer: rule.payer,
      workflowStep: rule.workflowStep,
      scope: rule.scope,
      condition: rule.condition,
      handling: rule.handling,
      status: rule.status,
      addedFrom: rule.addedFrom,
      effectiveFrom: rule.effectiveFrom,
      effectiveTo: rule.effectiveTo,
      provenance: rule.provenance,
    };
  }
}

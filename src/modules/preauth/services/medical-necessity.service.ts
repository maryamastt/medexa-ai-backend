import { Injectable } from '@nestjs/common';
import { RulesEvaluator } from '../../../infrastructure/rules-engine/rules.evaluator';
import type { RuleEvaluationResult } from '../../../infrastructure/rules-engine/types';
import {
  RuleLayer,
  RuleLayerOutcome,
  RuleSource,
  WorkflowStep,
  combineOutcomes,
} from '../../rules/constants/rule-enums';
import {
  resolvePrecedence,
  type PrecedenceResolution,
} from '../../rules/domain/precedence';
import { RegulatoryLayerService } from './regulatory-layer.service';

export interface MedicalNecessityInput {
  tenantId?: string | null;
  payer?: string | null;
  procedureCode: string;
  encounterClass?: string | null;
  facilityId?: string | null;
  facts: Record<string, unknown>;
  asOf?: Date;
}

export interface LayerEvaluation {
  layer: string;
  outcome: string;
  needsEscalation: boolean;
  decisions: RuleEvaluationResult['decisions'];
  matches: Array<{
    ruleId: string;
    code: string;
    outcome: string;
    handling: string;
    source: string;
    versionId?: string | null;
  }>;
  regulatoryHits?: Array<{
    key: string;
    title: string;
    outcome: string;
    reason: string;
  }>;
}

export interface MedicalNecessityResult {
  layers: LayerEvaluation[];
  overallOutcome: string;
  resolution: PrecedenceResolution;
  needsEscalation: boolean;
}

/**
 * WP-63–65 — three-layer medical necessity orchestrator.
 * Medexa + Learned via Group K RulesEvaluator; Regulatory via adapter.
 * Claude never participates here.
 */
@Injectable()
export class MedicalNecessityService {
  constructor(
    private readonly rules: RulesEvaluator,
    private readonly regulatory: RegulatoryLayerService,
  ) {}

  async evaluate(input: MedicalNecessityInput): Promise<MedicalNecessityResult> {
    const asOf = input.asOf ?? new Date();
    const context = {
      workflowStep: WorkflowStep.PRE_AUTHORIZATION,
      tenantId: input.tenantId,
      payer: input.payer,
      procedureCode: input.procedureCode,
      encounterClass: input.encounterClass,
      facilityId: input.facilityId,
      facts: input.facts,
      asOf,
    };

    const evalResult = await this.rules.evaluate(context);
    const medexaMatches = evalResult.matches.filter(
      (m) => m.rule.source === RuleSource.MEDEXA || m.rule.source === 'Medexa',
    );
    const learnedMatches = evalResult.matches.filter(
      (m) => m.rule.source === RuleSource.LEARNED || m.rule.source === 'Learned',
    );

    const medexaLayer = this.toLayer(
      RuleLayer.MEDEXA_BUSINESS,
      medexaMatches,
      evalResult,
    );
    const learnedLayer = this.toLayer(
      RuleLayer.LEARNED,
      learnedMatches,
      evalResult,
    );

    const reg = await this.regulatory.evaluate(input.facts);
    const regulatoryLayer: LayerEvaluation = {
      layer: RuleLayer.REGULATORY,
      outcome: reg.outcome,
      needsEscalation: false,
      decisions: [],
      matches: [],
      regulatoryHits: reg.hits,
    };

    const layers = [medexaLayer, regulatoryLayer, learnedLayer];
    /*
      Ordered resolution across registers (L2 ⊳ L1 ⊳ L3). `combineOutcomes`
      still folds *within* each layer in `toLayer()` below, where all rules have
      equal standing; it is not used across layers, because a commutative fold
      cannot say which register's citation governs.
    */
    const resolution = resolvePrecedence(
      layers.map((l) => ({ layer: l.layer, outcome: l.outcome as RuleLayerOutcome })),
    );
    const overallOutcome = resolution.overallOutcome;
    /*
      Escalation comes from a layer asking for it, the evaluator's own tie
      detection, or a precedence conflict — currently only a learned rule that
      attempted to block and was demoted to advisory.
    */
    const needsEscalation =
      layers.some((l) => l.needsEscalation) ||
      evalResult.needsEscalation ||
      resolution.conflicts.length > 0;

    return { layers, overallOutcome, resolution, needsEscalation };
  }

  private toLayer(
    layer: string,
    matches: RuleEvaluationResult['matches'],
    full: RuleEvaluationResult,
  ): LayerEvaluation {
    if (matches.length === 0) {
      return {
        layer,
        outcome: RuleLayerOutcome.PASS,
        needsEscalation: false,
        decisions: [],
        matches: [],
      };
    }
    const outcome = combineOutcomes(matches.map((m) => m.outcome));
    const tiedConflict =
      full.conflicts.length > 0 &&
      matches.some((m) =>
        full.conflicts.some(
          (c) => c.leftCode === m.rule.code || c.rightCode === m.rule.code,
        ),
      );

    return {
      layer,
      outcome,
      needsEscalation: tiedConflict,
      decisions: full.decisions.filter((d) =>
        matches.some((m) => m.rule.id === d.ruleId),
      ),
      matches: matches.map((m) => ({
        ruleId: m.rule.id,
        code: m.rule.code,
        outcome: m.outcome,
        handling: m.rule.handling,
        source: m.rule.source,
        versionId: m.version?.id ?? null,
      })),
    };
  }
}

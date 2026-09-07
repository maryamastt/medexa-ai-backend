import { Injectable } from '@nestjs/common';
import { RulesEvaluator } from '../../../infrastructure/rules-engine/rules.evaluator';
import type { RuleEvaluationResult } from '../../../infrastructure/rules-engine/types';
import type { GroupKEvaluation, LayerResult, RuleCitation } from '../../../infrastructure/rules-engine/evaluation';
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
  decisions: Array<{
    ruleId: string;
    code: string;
    outcome: string;
    text: string;
    rulesetVersion: string;
  }>;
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
 *
 * Adapted to the live-be GroupKEvaluation shape: the evaluator now returns
 * layered results with citations (not flat matches), so we map each
 * infrastructure LayerResult into our domain LayerEvaluation.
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
      facts: {
        ...input.facts,
        procedureCode: input.procedureCode,
        encounterClass: input.encounterClass,
        facilityId: input.facilityId,
      },
      asOf,
    };

    const evalResult: RuleEvaluationResult = await this.rules.evaluate(context);
    const groupK: GroupKEvaluation = evalResult.evaluation;

    /*
      The GroupKEvaluation.layers array contains the Medexa Business layer
      and optional BRVR/Regulatory citation layers. We split them into the
      three domain layers per WP-63–65.
    */
    const businessLayer = groupK.layers.find(
      (l) => l.layer === 'MedexaBusiness',
    );

    // Split business-layer citations by source into Medexa vs Learned
    const medexaCitations = (businessLayer?.citations ?? []).filter(
      (c) => c.source === 'MEDEXA' || c.source === 'INPATIENT',
    );
    const learnedCitations = (businessLayer?.citations ?? []).filter(
      (c) => c.source === 'LEARNED',
    );

    const medexaLayer = this.toLayer(
      RuleLayer.MEDEXA_BUSINESS,
      medexaCitations,
      businessLayer,
    );
    const learnedLayer = this.toLayer(
      RuleLayer.LEARNED,
      learnedCitations,
      businessLayer,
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
      Escalation comes from a layer asking for it, the evaluator's own
      escalation flag, or a precedence conflict — currently only a learned
      rule that attempted to block and was demoted to advisory.
    */
    const needsEscalation =
      layers.some((l) => l.needsEscalation) ||
      groupK.layers.some((l) => l.escalate) ||
      resolution.conflicts.length > 0;

    return { layers, overallOutcome, resolution, needsEscalation };
  }

  /**
   * Map infrastructure citations into the domain LayerEvaluation shape.
   * Citations carry the rule id, code, outcome, and text from the
   * versioned evaluation engine.
   */
  private toLayer(
    layer: string,
    citations: RuleCitation[],
    infraLayer: LayerResult | undefined,
  ): LayerEvaluation {
    if (citations.length === 0) {
      return {
        layer,
        outcome: RuleLayerOutcome.PASS,
        needsEscalation: false,
        decisions: [],
        matches: [],
      };
    }
    const outcome = combineOutcomes(citations.map((c) => c.outcome));
    const escalate = infraLayer?.escalate ?? false;

    return {
      layer,
      outcome,
      needsEscalation: escalate,
      decisions: citations.map((c) => ({
        ruleId: c.ruleId ?? '',
        code: c.code,
        outcome: c.outcome,
        text: c.text,
        rulesetVersion: c.rulesetVersion,
      })),
      matches: citations.map((c) => ({
        ruleId: c.ruleId ?? '',
        code: c.code,
        outcome: c.outcome,
        handling: c.text,
        source: c.source,
        versionId: null,
      })),
    };
  }
}

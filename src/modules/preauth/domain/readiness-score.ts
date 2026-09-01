/**
 * Explainable readiness / approval-likelihood score (feature-weighted, not ML black box).
 * Same pattern as eligibility CHECK_WEIGHTS — industry XAI for RCM agents.
 */

export interface ScoreFactor {
  key: string;
  weight: number;
  earned: number;
  detail: string;
}

export interface ReadinessInput {
  policyFound: boolean;
  overallOutcome: string;
  layerPassCount: number;
  layerTotal: number;
  missingDocCount: number;
  requiredDocCount: number;
  needsEscalation: boolean;
  hasNarrative: boolean;
}

export interface ReadinessResult {
  approvalLikelihood: number;
  topFactors: ScoreFactor[];
}

const WEIGHTS = {
  policyFound: 15,
  layersPass: 40,
  docsComplete: 30,
  noEscalation: 10,
  narrative: 5,
} as const;

export function computeApprovalLikelihood(input: ReadinessInput): ReadinessResult {
  const factors: ScoreFactor[] = [];

  factors.push({
    key: 'policy_found',
    weight: WEIGHTS.policyFound,
    earned: input.policyFound ? WEIGHTS.policyFound : 0,
    detail: input.policyFound ? 'PriorAuthPolicy matched' : 'No policy row',
  });

  const layerRatio =
    input.layerTotal > 0 ? input.layerPassCount / input.layerTotal : 0;
  const layerEarned = Math.round(WEIGHTS.layersPass * layerRatio);
  factors.push({
    key: 'rule_layers',
    weight: WEIGHTS.layersPass,
    earned: input.overallOutcome === 'Fail' ? 0 : layerEarned,
    detail: `${input.layerPassCount}/${input.layerTotal} layers Pass (outcome=${input.overallOutcome})`,
  });

  const docsEarned =
    input.requiredDocCount === 0
      ? WEIGHTS.docsComplete
      : Math.round(
          WEIGHTS.docsComplete *
            (1 - Math.min(1, input.missingDocCount / Math.max(1, input.requiredDocCount))),
        );
  factors.push({
    key: 'documents',
    weight: WEIGHTS.docsComplete,
    earned: docsEarned,
    detail: `${input.requiredDocCount - input.missingDocCount}/${input.requiredDocCount} docs provided`,
  });

  factors.push({
    key: 'no_escalation',
    weight: WEIGHTS.noEscalation,
    earned: input.needsEscalation ? 0 : WEIGHTS.noEscalation,
    detail: input.needsEscalation ? 'Rule conflict escalation' : 'No conflicts',
  });

  factors.push({
    key: 'necessity_narrative',
    weight: WEIGHTS.narrative,
    earned: input.hasNarrative ? WEIGHTS.narrative : 0,
    detail: input.hasNarrative ? 'Narrative present' : 'Narrative not drafted',
  });

  const approvalLikelihood = Math.max(
    0,
    Math.min(
      100,
      factors.reduce((sum, f) => sum + f.earned, 0),
    ),
  );

  const topFactors = [...factors].sort((a, b) => (b.weight - b.earned) - (a.weight - a.earned)).slice(0, 5);
  return { approvalLikelihood, topFactors };
}

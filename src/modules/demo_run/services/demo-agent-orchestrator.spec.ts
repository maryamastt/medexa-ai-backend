import { DecisionOutcome } from '../../../common/enums';
import type { RuleEvaluationResult } from '../../../infrastructure/rules-engine/rules.evaluator';

function preauthDecisionLabel(evaluation: RuleEvaluationResult, authRequired: boolean): string {
  if (!authRequired && evaluation.outcome === DecisionOutcome.APPROVED) return 'NOT_REQUIRED';
  if (evaluation.outcome === DecisionOutcome.APPROVED) return 'APPROVED';
  if (evaluation.outcome === DecisionOutcome.DENIED) return 'DENIED';
  if (evaluation.outcome === DecisionOutcome.REVIEW) return 'REVIEW';
  return String(evaluation.outcome);
}

describe('demo preauth decision labels', () => {
  it('maps optional auth to NOT_REQUIRED when rules pass', () => {
    expect(
      preauthDecisionLabel(
        { outcome: DecisionOutcome.APPROVED, reasons: [], matchedRuleIds: [], layerOutcome: 'Pass', asOf: '2026-01-01', evaluation: {} as never, deterministic: true },
        false,
      ),
    ).toBe('NOT_REQUIRED');
  });

  it('maps required auth approval to APPROVED', () => {
    expect(
      preauthDecisionLabel(
        { outcome: DecisionOutcome.APPROVED, reasons: [], matchedRuleIds: [], layerOutcome: 'Pass', asOf: '2026-01-01', evaluation: {} as never, deterministic: true },
        true,
      ),
    ).toBe('APPROVED');
  });
});

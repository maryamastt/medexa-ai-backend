import { toAgentRecommendation, ASSIST_CONFIDENCE_FLOOR } from './services/agent-recommendation.serializer';
import { AgentMode } from '../../common/enums';

describe('AgentRecommendation contract (API §4.8)', () => {
  it('maps rollup decision to domain enums and 0–100 confidence', () => {
    const rec = toAgentRecommendation({
      decision: 'UNDERPAID',
      confidence: 0.94,
      explanation: 'Line shortfall after gate clear.',
      recommendedAction: 'Flag variance',
      citedRuleIds: ['RECON-VR-84'],
      mode: AgentMode.ASSIST,
      lineOutcomes: [{ id: 'RECON-VR-84', outcome: 'UNDERPAID' }],
    });

    expect(rec).toMatchObject({
      decision: 'OPEN_VARIANCE',
      confidence: 94,
      explanation: 'Line shortfall after gate clear.',
      mode: AgentMode.ASSIST,
      rulesApplied: [{ id: 'RECON-VR-84', outcome: 'UNDERPAID' }],
    });
    expect(rec.topFactors.length).toBeGreaterThan(0);
  });

  it('flags requiresReview for low-confidence Assist', () => {
    const rec = toAgentRecommendation({
      decision: 'OPEN',
      confidence: 0.65,
      explanation: 'Investigation open.',
      recommendedAction: 'Investigate unmatched lines',
      citedRuleIds: ['RECON-VR-86'],
      mode: AgentMode.ASSIST,
      requiresReview: true,
    });
    expect(rec.decision).toBe('INVESTIGATE');
    expect(rec.confidence).toBe(65);
    expect(rec.requiresReview).toBe(true);
    expect(ASSIST_CONFIDENCE_FLOOR).toBe(70);
  });
});

import { mergeAssessment } from './merge-assessment';
import { RuleLayerOutcome } from '../../rules/constants/rule-enums';

/**
 * Hot-path complexity guard (IMPROVEMENTS #8).
 *
 * Merge is linear in layer count; this spec ensures a 10× layer set does not
 * exhibit super-linear wall-time growth (proxy for accidental quadratic paths).
 */
describe('preauth hot-path complexity', () => {
  function layersOf(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      layer: `L${(i % 3) + 1}` as 'L1' | 'L2' | 'L3',
      outcome:
        i % 4 === 0 ? RuleLayerOutcome.FAIL : RuleLayerOutcome.PASS,
      ruleCount: 1,
      needsEscalation: false,
    }));
  }

  function timeMerge(layerCount: number): number {
    const start = performance.now();
    for (let i = 0; i < 200; i += 1) {
      mergeAssessment({
        policy: {
          found: true,
          requirement: 'Required',
          policyRef: 'TEST',
          condition: null,
          requiredDocs: [],
        },
        layerSummaries: layersOf(layerCount),
        missingDocCount: 0,
        eligibilityAuthRequired: true,
        policyConditionFailed: false,
      });
    }
    return performance.now() - start;
  }

  it('merge scales roughly linearly with layer count', () => {
    const small = timeMerge(3);
    const large = timeMerge(30);
    // Allow generous headroom for CI jitter; catches accidental O(n²).
    expect(large).toBeLessThan(small * 20 + 5);
  });
});

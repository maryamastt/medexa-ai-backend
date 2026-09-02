import { combineOutcomes, evaluateRules, type EvaluationCatalog } from './evaluation';
import { LAYER_OUTCOME, type ExecutableRule } from './types';

function makeRule(code: string, extra: Partial<ExecutableRule> = {}): ExecutableRule {
  return {
    id: code,
    tenantId: null,
    code,
    kind: extra.kind ?? 'rule',
    source: extra.source ?? 'Medexa',
    payer: extra.payer ?? null,
    workflowStep: extra.workflowStep ?? 'Pre-Authorization',
    scope: '',
    condition: extra.condition ?? '',
    handling: extra.handling ?? 'Pass',
    provenance: '',
    status: 'Active',
    addedFrom: null,
    effectiveFrom: extra.effectiveFrom ?? null,
    effectiveTo: extra.effectiveTo ?? null,
    deletedAt: null,
    createdBy: '',
    updatedBy: '',
    ...extra,
  };
}

describe('layered evaluation', () => {
  it('folds Fail > Warning > Pass and empty as Pass', () => {
    expect(combineOutcomes([])).toBe(LAYER_OUTCOME.PASS);
    expect(combineOutcomes([LAYER_OUTCOME.PASS, LAYER_OUTCOME.FAIL])).toBe(LAYER_OUTCOME.FAIL);
    expect(combineOutcomes([LAYER_OUTCOME.WARNING, LAYER_OUTCOME.PASS])).toBe(LAYER_OUTCOME.WARNING);
  });

  it('pins the version in force on asOf, not today', () => {
    const catalog: EvaluationCatalog = {
      executable: [makeRule('PA-1', { condition: 'age > 5' })],
      versions: [
        {
          id: 'v1',
          ruleId: 'PA-1',
          version: 1,
          rulesetVersion: 'PA-1.v1',
          effectiveDate: '2020-01-01',
          effectiveTo: '2025-12-31',
          condition: 'age > 5',
          outcome: 'Pass',
          reasonCode: '',
          text: 'old',
        },
        {
          id: 'v2',
          ruleId: 'PA-1',
          version: 2,
          rulesetVersion: 'PA-1.v2',
          effectiveDate: '2026-01-01',
          effectiveTo: null,
          condition: 'age > 5',
          outcome: 'Fail',
          reasonCode: '',
          text: 'new',
        },
      ],
      regulatory: [],
      brvr: [],
    };
    const old = evaluateRules(catalog, { workflowStep: 'Pre-Authorization', facts: { age: 10 } }, { asOf: '2024-06-01' });
    const now = evaluateRules(catalog, { workflowStep: 'Pre-Authorization', facts: { age: 10 } }, { asOf: '2026-08-24' });
    expect(old.layers[0]?.citations[0]?.rulesetVersion).toBe('PA-1.v1');
    expect(old.layers[0]?.citations[0]?.outcome).toBe('Pass');
    expect(now.layers[0]?.citations[0]?.rulesetVersion).toBe('PA-1.v2');
    expect(now.outcome).toBe('Fail');
  });

  it('cites regulatory and BRVR as Pass without evaluating conditions', () => {
    const catalog: EvaluationCatalog = {
      executable: [],
      versions: [],
      regulatory: [
        {
          id: 'r1',
          key: 'CP-1',
          category: 'claims-procedure',
          title: 'Claims',
          shortLabel: 'Cite me',
          citation: 'DHA 1',
          summary: 'summary',
        },
      ],
      brvr: [
        {
          id: 'b1',
          eclVrId: 'ECL-VR-017',
          object: 'Diagnosis',
          element: 'Type',
          rule: 'exactly one Principal',
          transactions: ['Prior.Request'],
          local: false,
        },
      ],
    };
    const result = evaluateRules(catalog, { workflowStep: 'Pre-Authorization', facts: {} }, { asOf: '2026-08-24' });
    expect(result.outcome).toBe('Pass');
    expect(result.layers.flatMap((l) => l.citations).map((c) => c.source).sort()).toEqual(['BRVR', 'REGULATORY']);
  });
});

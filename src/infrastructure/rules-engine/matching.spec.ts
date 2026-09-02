import { matchRules, matchWinner, needsEscalation } from './matching';
import { specificity } from './selectors';
import { RULE_STATUS, type ExecutableRule } from './types';

function makeRule(code: string, extra: Partial<ExecutableRule> = {}): ExecutableRule {
  return {
    id: code,
    tenantId: extra.tenantId ?? null,
    code,
    kind: 'rule',
    source: 'Medexa',
    payer: extra.payer ?? null,
    workflowStep: extra.workflowStep ?? 'Pre-Authorization',
    scope: extra.scope ?? '',
    condition: extra.condition ?? '',
    handling: extra.handling ?? 'Pass',
    provenance: '',
    status: extra.status ?? RULE_STATUS.ACTIVE,
    addedFrom: null,
    effectiveFrom: extra.effectiveFrom ?? null,
    effectiveTo: extra.effectiveTo ?? null,
    deletedAt: extra.deletedAt ?? null,
    createdBy: '',
    updatedBy: '',
    ...extra,
  };
}

describe('selectors + matching', () => {
  it('scores specificity 0–3', () => {
    expect(specificity(makeRule('R'))).toBe(0);
    expect(specificity(makeRule('R', { tenantId: 't1' }))).toBe(1);
    expect(specificity(makeRule('R', { payer: 'Daman' }))).toBe(1);
    expect(specificity(makeRule('R', { condition: 'age > 5' }))).toBe(1);
    expect(specificity(makeRule('R', { tenantId: 't1', payer: 'Daman' }))).toBe(2);
    expect(specificity(makeRule('R', { payer: '' }))).toBe(0);
    expect(specificity(makeRule('R', { condition: '   ' }))).toBe(0);
  });

  it('ignores Under review and other workflow steps', () => {
    const catalog = [
      makeRule('LIVE', { condition: 'age > 5' }),
      makeRule('DRAFT', { condition: 'age > 5', status: RULE_STATUS.UNDER_REVIEW }),
      makeRule('ELIG', { workflowStep: 'Eligibility', condition: 'age > 5' }),
    ];
    const result = matchRules(catalog, { workflowStep: 'Pre-Authorization', facts: { age: 10 } });
    expect(result.matches.map((m) => m.rule.code)).toEqual(['LIVE']);
  });

  it('ranks by specificity then code; equal handling is not a conflict', () => {
    const catalog = [
      makeRule('DEFAULT', { handling: 'Require MRI' }),
      makeRule('SPECIFIC', { payer: 'Daman', handling: 'Require MRI' }),
    ];
    const result = matchRules(catalog, { workflowStep: 'Pre-Authorization', payer: 'Daman', facts: {} });
    expect(result.matches.map((m) => m.rule.code)).toEqual(['SPECIFIC', 'DEFAULT']);
    expect(needsEscalation(result)).toBe(false);
    expect(matchWinner(result)?.rule.code).toBe('SPECIFIC');
  });

  it('escalates when the top specificity tier disagrees on handling', () => {
    const catalog = [
      makeRule('A', { payer: 'Daman', handling: 'Deny' }),
      makeRule('B', { payer: 'Daman', handling: 'Allow' }),
    ];
    const result = matchRules(catalog, { workflowStep: 'Pre-Authorization', payer: 'Daman', facts: {} });
    expect(needsEscalation(result)).toBe(true);
    expect(matchWinner(result)).toBeNull();
  });

  it('skips bad conditions instead of crashing', () => {
    const catalog = [makeRule('BAD', { condition: 'age >' })];
    const result = matchRules(catalog, { workflowStep: 'Pre-Authorization', facts: { age: 10 } });
    expect(result.matches).toEqual([]);
    expect(result.skipped[0]?.code).toBe('BAD');
  });
});

import { detectConflicts, findConflictsFor, intervalFromRule, validateNoConflicts, RuleConflictError } from './conflicts';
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
    scope: '',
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

describe('authoring conflicts', () => {
  it('flags equal-specificity overlapping rules with different handling', () => {
    const a = makeRule('A', { payer: 'Daman', handling: 'Deny' });
    const b = makeRule('B', { payer: 'Daman', handling: 'Allow' });
    const hits = detectConflicts([intervalFromRule(a), intervalFromRule(b)]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.left.code).toBe('A');
  });

  it('does not flag unequal specificity (precedence, not conflict)', () => {
    const a = makeRule('A', { handling: 'Deny' });
    const b = makeRule('B', { payer: 'Daman', handling: 'Allow' });
    expect(detectConflicts([intervalFromRule(a), intervalFromRule(b)])).toHaveLength(0);
  });

  it('does not flag the same handling text', () => {
    const a = makeRule('A', { payer: 'Daman', handling: 'Require MRI' });
    const b = makeRule('B', { payer: 'Daman', handling: 'Require MRI' });
    expect(detectConflicts([intervalFromRule(a), intervalFromRule(b)])).toHaveLength(0);
  });

  it('validateNoConflicts throws structured RuleConflictError', () => {
    const live = makeRule('LIVE', { payer: 'Daman', handling: 'Deny' });
    const draft = makeRule('DRAFT', { payer: 'Daman', handling: 'Allow' });
    expect(() => validateNoConflicts(draft, [live])).toThrow(RuleConflictError);
    expect(findConflictsFor(draft, [live])).toHaveLength(1);
  });
});

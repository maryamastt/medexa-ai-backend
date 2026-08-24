import {
  ConditionEvaluationError,
  ConditionSecurityError,
  ConditionSyntaxError,
  evaluateCondition,
  validateCondition,
} from './conditions';

describe('condition DSL', () => {
  it('evaluates comparisons, membership, dotted paths, and booleans', () => {
    expect(evaluateCondition('age >= 65', { age: 70 })).toBe(true);
    expect(evaluateCondition('age >= 65', { age: 10 })).toBe(false);
    expect(evaluateCondition('diagnosis_code in ["M54.5", "M54.16"]', { diagnosis_code: 'M54.5' })).toBe(true);
    expect(evaluateCondition('code in covered_codes', { code: '99213', covered_codes: ['99213'] })).toBe(true);
    expect(evaluateCondition('code in ("99213", "99214")', { code: '99213' })).toBe(true);
    expect(evaluateCondition('documents.imaging_report == None', { documents: { imaging_report: null } })).toBe(true);
    expect(evaluateCondition('a.b.c.d == 7', { a: { b: { c: { d: 7 } } } })).toBe(true);
    expect(evaluateCondition('age >= 65 and payer == "Daman"', { age: 70, payer: 'Daman' })).toBe(true);
    expect(evaluateCondition('not urgent', { urgent: false })).toBe(true);
    expect(evaluateCondition('not age >= 65', { age: 70 })).toBe(false);
    expect(evaluateCondition('18 <= age < 65', { age: 40 })).toBe(true);
    expect(evaluateCondition('18 <= age < 65', { age: 70 })).toBe(false);
  });

  it('returns a real boolean for truthy facts', () => {
    expect(evaluateCondition('flag', { flag: 'non-empty string' })).toBe(true);
    expect(evaluateCondition('count', { count: 0 })).toBe(false);
    expect(evaluateCondition('', {})).toBe(true);
  });

  it('treats null as a missing name, None as a literal', () => {
    const context = { documents: { imaging_report: null } };
    expect(evaluateCondition('documents.imaging_report == None', context)).toBe(true);
    expect(() => evaluateCondition('documents.imaging_report == null', context)).toThrow(ConditionEvaluationError);
  });

  it('validate walks every node so a call behind False and is still rejected', () => {
    expect(validateCondition('')).toBeNull();
    expect(validateCondition('some.field.nobody.has.yet == 1')).toBeNull();
    expect(validateCondition('1 == 2 and __import__("os")')).not.toBeNull();
    expect(() => evaluateCondition('1 == 2 and foo()', {})).toThrow(ConditionSecurityError);
  });

  it('rejects trailing tokens and unterminated strings', () => {
    expect(validateCondition('age > 5 garbage')).not.toBeNull();
    expect(() => evaluateCondition('"oops', {})).toThrow(ConditionSyntaxError);
  });

  it('names missing facts with the full dotted path', () => {
    expect(() => evaluateCondition('documents.imaging_report == None', { documents: {} })).toThrow(
      /documents\.imaging_report/,
    );
  });
});

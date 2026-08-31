import { toApiRuleStatus, RuleStatus, combineOutcomes, RuleLayerOutcome } from './rule-enums';

describe('rule-enums mappers', () => {
  it('projects LLD status to API wire status', () => {
    expect(toApiRuleStatus(RuleStatus.RETIRED)).toBe('RETIRED');
    expect(toApiRuleStatus(RuleStatus.UNDER_REVIEW)).toBe('UNDER_REVIEW');
    expect(toApiRuleStatus(RuleStatus.ACTIVE)).toBe('ACTIVE');
    expect(
      toApiRuleStatus(RuleStatus.ACTIVE, new Date('2099-01-01'), new Date('2026-08-25')),
    ).toBe('SCHEDULED');
  });

  it('combines outcomes with Fail > Warning > Pass', () => {
    expect(combineOutcomes([RuleLayerOutcome.PASS, RuleLayerOutcome.WARNING])).toBe(
      RuleLayerOutcome.WARNING,
    );
    expect(
      combineOutcomes([
        RuleLayerOutcome.PASS,
        RuleLayerOutcome.WARNING,
        RuleLayerOutcome.FAIL,
      ]),
    ).toBe(RuleLayerOutcome.FAIL);
  });
});

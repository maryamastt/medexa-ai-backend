import { InMemoryRulesStore } from './catalog';
import { activateLearnedRule, DraftInvalid, NotRulesEngineChange, promoteDivergenceResolution } from './learned';
import { RULE_STATUS } from './types';

describe('WP-106 learned mint', () => {
  function setup(categoryKey: string) {
    const store = new InMemoryRulesStore();
    store.saveDivergence({
      id: 'div-1',
      tenantId: 'tenant-a',
      caseId: null,
      agent: 'preauth',
      payer: 'Daman',
      status: 'RESOLVED',
    });
    store.saveResolution({
      id: 'res-1',
      tenantId: 'tenant-a',
      divergenceId: 'div-1',
      categoryKey,
      notes: '',
      rulesEngineChange: store.getCategory(categoryKey)?.rulesEngineChange ?? false,
      createdRuleId: null,
      resolvedBy: 'reviewer',
    });
    return store;
  }

  const draft = {
    code: 'LRN-001',
    workflowStep: 'Pre-Authorization',
    scope: 'MRI',
    condition: 'age >= 65',
    handling: 'Require MRI',
  };

  it('mints Under review only for agent-gap / new-payer-rule', () => {
    const store = setup('agent-gap');
    const result = promoteDivergenceResolution(store, store.getResolution('res-1')!, draft, 'tester');
    expect(result.created).toBe(true);
    expect(result.rule.status).toBe(RULE_STATUS.UNDER_REVIEW);
    expect(result.rule.source).toBe('Learned');
    const replay = promoteDivergenceResolution(store, store.getResolution('res-1')!, draft, 'tester');
    expect(replay.created).toBe(false);
  });

  it('refuses the six categories that do not change the engine', () => {
    const store = setup('coding-data-issue');
    expect(() => promoteDivergenceResolution(store, store.getResolution('res-1')!, draft)).toThrow(
      NotRulesEngineChange,
    );
  });

  it('refuses a bad condition at mint time', () => {
    const store = setup('new-payer-rule');
    expect(() =>
      promoteDivergenceResolution(store, store.getResolution('res-1')!, { ...draft, condition: 'foo()' }),
    ).toThrow(DraftInvalid);
  });

  it('quarantines until activate; selectors ignore Under review', () => {
    const store = setup('agent-gap');
    const { rule } = promoteDivergenceResolution(store, store.getResolution('res-1')!, draft);
    expect(store.listRules({ status: RULE_STATUS.ACTIVE }).map((r) => r.id)).not.toContain(rule.id);
    const live = activateLearnedRule(store, rule.id, 'author');
    expect(live.status).toBe(RULE_STATUS.ACTIVE);
  });
});

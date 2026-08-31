import { ResolutionCategoryKey, RULES_ENGINE_CHANGE_KEYS } from './rule-enums';

/**
 * Seed rows for resolution_category (WP-66 / WP-106).
 * rulesEngineChange=true only for the two categories allowed to mint rules.
 */
export const RESOLUTION_CATEGORY_SEED: ReadonlyArray<{
  key: string;
  label: string;
  rulesEngineChange: boolean;
  sortOrder: number;
}> = [
  {
    key: ResolutionCategoryKey.AGENT_GAP,
    label: 'Agent gap',
    rulesEngineChange: true,
    sortOrder: 1,
  },
  {
    key: ResolutionCategoryKey.NEW_PAYER_RULE,
    label: 'New payer rule',
    rulesEngineChange: true,
    sortOrder: 2,
  },
  {
    key: ResolutionCategoryKey.PROVIDER_WORKFLOW_ISSUE,
    label: 'Provider workflow issue',
    rulesEngineChange: false,
    sortOrder: 3,
  },
  {
    key: ResolutionCategoryKey.CODING_DATA_ISSUE,
    label: 'Coding / data issue',
    rulesEngineChange: false,
    sortOrder: 4,
  },
  {
    key: ResolutionCategoryKey.MISSING_DOCUMENT_ISSUE,
    label: 'Missing document issue',
    rulesEngineChange: false,
    sortOrder: 5,
  },
  {
    key: ResolutionCategoryKey.HUMAN_REVIEWER_CORRECTION,
    label: 'Human reviewer correction',
    rulesEngineChange: false,
    sortOrder: 6,
  },
  {
    key: ResolutionCategoryKey.PAYER_CLEARINGHOUSE_AMBIGUITY,
    label: 'Payer / clearinghouse ambiguity',
    rulesEngineChange: false,
    sortOrder: 7,
  },
  {
    key: ResolutionCategoryKey.NO_ACTION_REQUIRED,
    label: 'No action required',
    rulesEngineChange: false,
    sortOrder: 8,
  },
];

export function isRulesEngineChangeCategory(key: string): boolean {
  return RULES_ENGINE_CHANGE_KEYS.has(key);
}

/** Eight override / divergence categories (LLD / WP-111). */
export const DIVERGENCE_CATEGORIES = [
  'agent-gap',
  'new-payer-rule',
  'provider-workflow-issue',
  'coding-data-issue',
  'missing-document-issue',
  'human-reviewer-correction',
  'payer-clearinghouse-ambiguity',
  'no-action-required',
] as const;

export type DivergenceCategory = (typeof DIVERGENCE_CATEGORIES)[number];

export const LEARNABLE_CATEGORIES: ReadonlySet<string> = new Set([
  'agent-gap',
  'new-payer-rule',
]);

export function isDivergenceCategory(v: string): v is DivergenceCategory {
  return (DIVERGENCE_CATEGORIES as readonly string[]).includes(v);
}

/** Categories that may mint learned rules after enough matching divergences. */
export function canMintLearnedRule(category: string): boolean {
  return LEARNABLE_CATEGORIES.has(category);
}

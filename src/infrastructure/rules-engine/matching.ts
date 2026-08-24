import { ConditionError, evaluateCondition } from './conditions';
import { contextFacts, selectCandidateAdmissionRules, selectCandidateRules, specificity } from './selectors';
import type { RuleContext } from './selectors';
import type { ExecutableRule } from './types';

export interface RuleMatch {
  rule: ExecutableRule;
  specificity: number;
}

export interface RuleSkip {
  code: string;
  reason: string;
}

export interface MatchResult {
  matches: RuleMatch[];
  skipped: RuleSkip[];
  conflicting: RuleMatch[];
}

export function matchWinner(result: MatchResult): RuleMatch | null {
  if (result.conflicting.length || result.matches.length === 0) return null;
  return result.matches[0] ?? null;
}

export function needsEscalation(result: MatchResult): boolean {
  return result.conflicting.length > 0;
}

function evaluateAll(
  rules: ExecutableRule[],
  context: RuleContext,
): { matches: RuleMatch[]; skipped: RuleSkip[] } {
  const matches: RuleMatch[] = [];
  const skipped: RuleSkip[] = [];
  const facts = contextFacts(context);
  for (const rule of rules) {
    try {
      const fired = evaluateCondition(rule.condition, facts);
      if (fired) matches.push({ rule, specificity: specificity(rule) });
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      const message = err instanceof Error ? err.message : String(err);
      skipped.push({
        code: rule.code,
        reason: err instanceof ConditionError ? `${name}: ${message}` : `${name}: ${message}`,
      });
    }
  }
  return { matches, skipped };
}

function rank(matches: RuleMatch[]): RuleMatch[] {
  return [...matches].sort((a, b) => b.specificity - a.specificity || a.rule.code.localeCompare(b.rule.code));
}

function findConflicts(ranked: RuleMatch[]): RuleMatch[] {
  if (!ranked.length) return [];
  const top = ranked[0]!.specificity;
  const tied = ranked.filter((m) => m.specificity === top);
  if (tied.length < 2) return [];
  const handlings = new Set(tied.map((m) => m.rule.handling));
  if (handlings.size < 2) return [];
  return tied;
}

export function matchRules(
  catalog: readonly ExecutableRule[],
  context: RuleContext,
  options: { includeAdmission?: boolean } = {},
): MatchResult {
  const candidates = [...selectCandidateRules(catalog, context)];
  if (options.includeAdmission) {
    candidates.push(...selectCandidateAdmissionRules(catalog, context));
  }
  const { matches, skipped } = evaluateAll(candidates, context);
  const ranked = rank(matches);
  return {
    matches: ranked,
    skipped,
    conflicting: findConflicts(ranked),
  };
}

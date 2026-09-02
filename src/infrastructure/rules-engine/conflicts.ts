import { specificity } from './selectors';
import type { ExecutableRule } from './types';

const OPEN_START = '0001-01-01';
const OPEN_END = '9999-12-31';

export interface RuleInterval {
  code: string;
  workflowStep: string;
  handling: string;
  condition: string;
  start: string;
  end: string;
  tenantId: string | null;
  payer: string | null;
  ruleId: string | null;
}

export interface RuleConflict {
  left: RuleInterval;
  right: RuleInterval;
  overlapStart: string;
  overlapEnd: string;
}

export class RuleConflictError extends Error {
  constructor(readonly conflicts: RuleConflict[]) {
    const detail = conflicts.map(describeConflict).join('; ');
    super(`${conflicts.length} rule conflict(s): ${detail}`);
    this.name = 'RuleConflictError';
  }
}

export function describeConflict(conflict: RuleConflict): string {
  return `${conflict.left.code} vs ${conflict.right.code} [${bound(conflict.overlapStart)}..${bound(conflict.overlapEnd)}]`;
}

function bound(value: string): string {
  if (value === OPEN_START) return 'always';
  if (value === OPEN_END) return 'open';
  return value;
}

export function intervalFromRule(rule: Pick<
  ExecutableRule,
  'code' | 'workflowStep' | 'handling' | 'condition' | 'effectiveFrom' | 'effectiveTo' | 'tenantId' | 'payer' | 'id'
>): RuleInterval {
  return {
    code: rule.code,
    workflowStep: rule.workflowStep,
    handling: rule.handling,
    condition: rule.condition,
    start: rule.effectiveFrom || OPEN_START,
    end: rule.effectiveTo || OPEN_END,
    tenantId: rule.tenantId,
    payer: rule.payer || null,
    ruleId: rule.id,
  };
}

function wildcardMatch(left: unknown, right: unknown): boolean {
  return left == null || right == null || left === right;
}

function scopeOverlaps(left: RuleInterval, right: RuleInterval): boolean {
  return (
    left.workflowStep === right.workflowStep &&
    wildcardMatch(left.tenantId, right.tenantId) &&
    wildcardMatch(left.payer, right.payer)
  );
}

function timeOverlap(left: RuleInterval, right: RuleInterval): [string, string] | null {
  const start = left.start > right.start ? left.start : right.start;
  const end = left.end < right.end ? left.end : right.end;
  return start <= end ? [start, end] : null;
}

export function pairConflict(left: RuleInterval, right: RuleInterval): RuleConflict | null {
  if (left.code === right.code) return null;
  if (!scopeOverlaps(left, right)) return null;
  const window = timeOverlap(left, right);
  if (!window) return null;
  if (specificity(left) !== specificity(right)) return null;
  if (left.handling.trim() === right.handling.trim()) return null;
  const [first, second] = [left, right].sort((a, b) => a.code.localeCompare(b.code));
  return { left: first!, right: second!, overlapStart: window[0], overlapEnd: window[1] };
}

export function detectConflicts(intervals: Iterable<RuleInterval>): RuleConflict[] {
  const buckets = new Map<string, RuleInterval[]>();
  for (const interval of intervals) {
    const list = buckets.get(interval.workflowStep) ?? [];
    list.push(interval);
    buckets.set(interval.workflowStep, list);
  }
  const conflicts: RuleConflict[] = [];
  for (const step of [...buckets.keys()].sort()) {
    conflicts.push(...sweep(buckets.get(step)!));
  }
  return conflicts;
}

function sweep(intervals: RuleInterval[]): RuleConflict[] {
  const ordered = [...intervals].sort((a, b) => a.start.localeCompare(b.start) || a.code.localeCompare(b.code));
  const conflicts: RuleConflict[] = [];
  let active: RuleInterval[] = [];
  for (const current of ordered) {
    active = active.filter((interval) => interval.end >= current.start);
    for (const earlier of active) {
      const found = pairConflict(earlier, current);
      if (found) conflicts.push(found);
    }
    active.push(current);
  }
  return conflicts;
}

export function siblingsFor(
  rule: ExecutableRule,
  all: readonly ExecutableRule[],
): ExecutableRule[] {
  return all.filter((sibling) => {
    if (sibling.kind !== 'rule') return false;
    if (sibling.id === rule.id) return false;
    if (sibling.status !== 'Active' || sibling.deletedAt) return false;
    if (sibling.workflowStep !== rule.workflowStep) return false;
    if (rule.tenantId != null && sibling.tenantId != null && sibling.tenantId !== rule.tenantId) {
      return false;
    }
    if (rule.payer && sibling.payer && sibling.payer !== rule.payer) return false;
    return true;
  });
}

export function findConflictsFor(rule: ExecutableRule, all: readonly ExecutableRule[]): RuleConflict[] {
  const proposed = intervalFromRule(rule);
  const found: RuleConflict[] = [];
  for (const sibling of siblingsFor(rule, all)) {
    const hit = pairConflict(proposed, intervalFromRule(sibling));
    if (hit) found.push(hit);
  }
  return found.sort((a, b) => a.left.code.localeCompare(b.left.code) || a.right.code.localeCompare(b.right.code));
}

export function validateNoConflicts(rule: ExecutableRule, all: readonly ExecutableRule[]): void {
  const conflicts = findConflictsFor(rule, all);
  if (conflicts.length) throw new RuleConflictError(conflicts);
}

export function auditRuleset(
  all: readonly ExecutableRule[],
  tenantId?: string | null,
): RuleConflict[] {
  const rows = all.filter((rule) => {
    if (rule.kind !== 'rule' || rule.status !== 'Active' || rule.deletedAt) return false;
    if (tenantId != null && rule.tenantId != null && rule.tenantId !== tenantId) return false;
    return true;
  });
  return detectConflicts(rows.map(intervalFromRule));
}

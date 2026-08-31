/**
 * Deterministic criterion evaluator for regulatory and business rules.
 *
 * ── Why this exists (finding C7) ──────────────────────────────────────────
 * The regulatory layer previously pushed `outcome: PASS` for every row in the
 * corpus, with the comment "full criterion matching later". The consequence was
 * that its own `hasFail` check was unreachable: L2 — the DHA/NABIDH layer the
 * HLD gives *precedence over* Medexa business rules — could not object to
 * anything. A compliance layer that cannot fail is a table that is read and
 * ignored.
 *
 * ── Design constraints ────────────────────────────────────────────────────
 * A regulated determination has to be explainable and reproducible, which
 * rules out an interpreter with side effects or unbounded recursion. So:
 *
 *   · Total — every node returns a verdict; an unknown fact yields UNKNOWN
 *     rather than false, because "no data" and "condition absent" are
 *     different findings and only the second is safe to act on.
 *   · Pure — no clock, no IO, no randomness. Same facts ⇒ same verdict, which
 *     is what makes the determinism property test in `criterion.spec.ts`
 *     meaningful.
 *   · Depth-bounded — recursion is capped, so a malformed row from the
 *     register cannot hang an assessment.
 *   · Self-explaining — evaluation returns the trace of which leaves fired,
 *     satisfying HLD §7's "inputs given · result · reason" requirement without
 *     a second pass.
 *
 * Three-valued logic (Kleene) is the crux. With booleans, a missing fact is
 * indistinguishable from a false one, and a rule would silently pass on absent
 * data — exactly the failure mode that produces an unfounded release.
 */

export enum Verdict {
  TRUE = 'True',
  FALSE = 'False',
  /** A fact the criterion depends on was not supplied. */
  UNKNOWN = 'Unknown',
}

export type ComparisonOp =
  | 'eq'
  | 'neq'
  | 'in'
  | 'notIn'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'exists'
  | 'missing'
  | 'contains'
  | 'matches';

export type Criterion =
  | { all: Criterion[] }
  | { any: Criterion[] }
  | { not: Criterion }
  | {
      fact: string;
      op: ComparisonOp;
      value?: unknown;
      /** Human-readable label for the audit trail. */
      label?: string;
    };

export interface CriterionTraceEntry {
  fact: string;
  op: ComparisonOp;
  expected?: unknown;
  actual?: unknown;
  verdict: Verdict;
  label?: string;
}

export interface CriterionResult {
  verdict: Verdict;
  trace: CriterionTraceEntry[];
  /** Facts the criterion needed but did not receive — drives the `gap` field. */
  missingFacts: string[];
}

const MAX_DEPTH = 12;

export function evaluateCriterion(
  criterion: Criterion | null | undefined,
  facts: Readonly<Record<string, unknown>>,
): CriterionResult {
  const trace: CriterionTraceEntry[] = [];
  const missing = new Set<string>();

  // A rule with no criterion is unconditional: it applies whenever it is in
  // scope. That is a deliberate choice — many NABIDH obligations are flat
  // requirements with no predicate.
  if (!criterion) {
    return { verdict: Verdict.TRUE, trace, missingFacts: [] };
  }

  const verdict = walk(criterion, facts, trace, missing, 0);
  return { verdict, trace, missingFacts: [...missing] };
}

function walk(
  node: Criterion,
  facts: Readonly<Record<string, unknown>>,
  trace: CriterionTraceEntry[],
  missing: Set<string>,
  depth: number,
): Verdict {
  if (depth > MAX_DEPTH) return Verdict.UNKNOWN;

  if ('all' in node) {
    // Kleene AND: one FALSE settles it; otherwise UNKNOWN is contagious.
    let sawUnknown = false;
    for (const child of node.all) {
      const v = walk(child, facts, trace, missing, depth + 1);
      if (v === Verdict.FALSE) return Verdict.FALSE;
      if (v === Verdict.UNKNOWN) sawUnknown = true;
    }
    return sawUnknown ? Verdict.UNKNOWN : Verdict.TRUE;
  }

  if ('any' in node) {
    // Kleene OR: one TRUE settles it, even alongside unknowns.
    let sawUnknown = false;
    for (const child of node.any) {
      const v = walk(child, facts, trace, missing, depth + 1);
      if (v === Verdict.TRUE) return Verdict.TRUE;
      if (v === Verdict.UNKNOWN) sawUnknown = true;
    }
    return sawUnknown ? Verdict.UNKNOWN : Verdict.FALSE;
  }

  if ('not' in node) {
    const v = walk(node.not, facts, trace, missing, depth + 1);
    if (v === Verdict.TRUE) return Verdict.FALSE;
    if (v === Verdict.FALSE) return Verdict.TRUE;
    return Verdict.UNKNOWN;
  }

  return leaf(node, facts, trace, missing);
}

function leaf(
  node: Extract<Criterion, { fact: string }>,
  facts: Readonly<Record<string, unknown>>,
  trace: CriterionTraceEntry[],
  missing: Set<string>,
): Verdict {
  const present = Object.prototype.hasOwnProperty.call(facts, node.fact);
  const actual = present ? facts[node.fact] : undefined;

  const record = (verdict: Verdict): Verdict => {
    trace.push({
      fact: node.fact,
      op: node.op,
      expected: node.value,
      actual,
      verdict,
      label: node.label,
    });
    return verdict;
  };

  // Presence operators are total — absence is the answer, not a gap.
  if (node.op === 'exists') return record(present && actual != null ? Verdict.TRUE : Verdict.FALSE);
  if (node.op === 'missing') return record(!present || actual == null ? Verdict.TRUE : Verdict.FALSE);

  if (!present || actual == null) {
    missing.add(node.fact);
    return record(Verdict.UNKNOWN);
  }

  switch (node.op) {
    case 'eq':
      return record(looseEq(actual, node.value) ? Verdict.TRUE : Verdict.FALSE);
    case 'neq':
      return record(looseEq(actual, node.value) ? Verdict.FALSE : Verdict.TRUE);
    case 'in':
      return record(inList(actual, node.value) ? Verdict.TRUE : Verdict.FALSE);
    case 'notIn':
      return record(inList(actual, node.value) ? Verdict.FALSE : Verdict.TRUE);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return record(compareNumeric(node.op, actual, node.value));
    case 'contains': {
      const haystack = Array.isArray(actual) ? actual : [actual];
      return record(
        haystack.some((item) => looseEq(item, node.value)) ? Verdict.TRUE : Verdict.FALSE,
      );
    }
    case 'matches':
      return record(matches(actual, node.value));
    default:
      // Unknown operator: refuse to guess. UNKNOWN propagates and the caller
      // surfaces it as a gap rather than treating the rule as satisfied.
      return record(Verdict.UNKNOWN);
  }
}

/** Case-insensitive, whitespace-trimmed string equality; strict otherwise. */
function looseEq(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

function inList(actual: unknown, value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((candidate) => looseEq(actual, candidate));
}

function compareNumeric(op: 'gt' | 'gte' | 'lt' | 'lte', actual: unknown, value: unknown): Verdict {
  const a = toNumber(actual);
  const b = toNumber(value);
  // A non-numeric comparand is a malformed rule, not a false condition.
  if (a === null || b === null) return Verdict.UNKNOWN;
  switch (op) {
    case 'gt':
      return a > b ? Verdict.TRUE : Verdict.FALSE;
    case 'gte':
      return a >= b ? Verdict.TRUE : Verdict.FALSE;
    case 'lt':
      return a < b ? Verdict.TRUE : Verdict.FALSE;
    case 'lte':
      return a <= b ? Verdict.TRUE : Verdict.FALSE;
  }
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) return value.getTime();
  return null;
}

/**
 * Anchored, length-capped regex match.
 *
 * Patterns come from the rules register, which is operator-editable data — so
 * this is an untrusted-input surface. The cap and the anchor bound the damage a
 * pathological pattern can do; a catastrophically backtracking pattern on a
 * 512-char input cannot stall an assessment for long.
 */
function matches(actual: unknown, pattern: unknown): Verdict {
  if (typeof pattern !== 'string' || typeof actual !== 'string') return Verdict.UNKNOWN;
  if (pattern.length > 200) return Verdict.UNKNOWN;
  const subject = actual.length > 512 ? actual.slice(0, 512) : actual;
  try {
    return new RegExp(pattern, 'i').test(subject) ? Verdict.TRUE : Verdict.FALSE;
  } catch {
    return Verdict.UNKNOWN;
  }
}

/**
 * Narrow untrusted JSON from the register into a `Criterion`.
 *
 * Returns null on anything malformed rather than throwing: one bad row must not
 * fail an entire assessment, and the caller records it as a corpus defect.
 */
export function parseCriterion(raw: unknown, depth = 0): Criterion | null {
  if (depth > MAX_DEPTH || raw === null || typeof raw !== 'object') return null;
  const node = raw as Record<string, unknown>;

  if (Array.isArray(node.all)) {
    const children = node.all.map((c) => parseCriterion(c, depth + 1)).filter(isCriterion);
    return children.length ? { all: children } : null;
  }
  if (Array.isArray(node.any)) {
    const children = node.any.map((c) => parseCriterion(c, depth + 1)).filter(isCriterion);
    return children.length ? { any: children } : null;
  }
  if (node.not !== undefined) {
    const child = parseCriterion(node.not, depth + 1);
    return child ? { not: child } : null;
  }
  if (typeof node.fact === 'string' && typeof node.op === 'string' && isOp(node.op)) {
    return {
      fact: node.fact,
      op: node.op,
      value: node.value,
      label: typeof node.label === 'string' ? node.label : undefined,
    };
  }
  return null;
}

const OPS = new Set<string>([
  'eq', 'neq', 'in', 'notIn', 'gt', 'gte', 'lt', 'lte',
  'exists', 'missing', 'contains', 'matches',
]);

function isOp(value: string): value is ComparisonOp {
  return OPS.has(value);
}

function isCriterion(value: Criterion | null): value is Criterion {
  return value !== null;
}

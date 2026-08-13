"""
apps/rules/conflicts.py

Authoring-time conflict detection — LLD §3.3.10, §3.5; SOW WP-105 (precedence),
WP-106 (learned-rule promotion gate).

matching.py finds conflicts while a patient's claim is being decided. This file
finds them while the rule is being written, which is the only time a conflict is
cheap to fix. Same underlying question, moved from runtime to authoring time —
the difference between a compiler error and a production incident.

The model: a rule is a box in four dimensions — tenant, payer, workflow_step and
an effective-date interval. Two rules can only clash where their boxes overlap,
and two boxes overlap only if they overlap on every axis. Add two more tests —
equal specificity (otherwise precedence already decides it) and different
handling (otherwise they merely agree) — and that is the whole definition of a
conflict.

Specificity is imported from selectors.py rather than reimplemented, on purpose:
this check must flag exactly what matching.py would flag at runtime. Two
different notions of "equally specific" would let a rule pass review and then
escalate on every single case.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date

from django.db.models import Q, QuerySet

from apps.common.enums import RuleStatus
from apps.rules.models import Rule
from apps.rules.selectors import specificity

_OPEN_START = date.min
_OPEN_END = date.max


def _format_bound(value: date) -> str:
    """Render the sentinel dates as words, so error messages read cleanly."""
    if value == _OPEN_START:
        return "always"
    if value == _OPEN_END:
        return "open"
    return value.isoformat()


@dataclass(frozen=True, slots=True)
class RuleInterval:
    """
    A rule reduced to just the fields a conflict depends on.

    Deliberately not a Django model instance. Detection is pure logic, so it
    should run on plain data with no database attached — which is what makes it
    testable in milliseconds and reusable on a rule that has not been saved yet
    (the WP-106 case: check the learned rule BEFORE it becomes a row).

    NULL effective dates become date.min / date.max. Substituting sentinels for
    "unbounded" means every comparison downstream is a plain date comparison
    with no None-checks scattered through it — the None handling happens once,
    here, at the boundary.
    """

    code: str
    workflow_step: str
    handling: str
    condition: str
    start: date
    end: date
    tenant_id: uuid.UUID | None = None
    payer: str | None = None
    rule_id: uuid.UUID | None = None

    @classmethod
    def from_rule(cls, rule: Rule) -> RuleInterval:
        """
        Project a Rule row (saved or not) onto the conflict dimensions.

        `rule.payer or None` folds empty string into NULL so both spellings of
        "payer-agnostic" behave identically — the same truthiness test
        specificity() already uses, kept consistent on purpose.
        """
        return cls(
            code=rule.code,
            workflow_step=rule.workflow_step,
            handling=rule.handling,
            condition=rule.condition,
            start=rule.effective_from or _OPEN_START,
            end=rule.effective_to or _OPEN_END,
            tenant_id=rule.tenant_id,
            payer=rule.payer or None,
            rule_id=rule.id,
        )


@dataclass(frozen=True, slots=True)
class RuleConflict:
    """
    Two rules that overlap, tie on specificity, and disagree.

    The overlap window is reported, not just the fact of overlap, because it
    tells the author how to fix it: very often the right answer is to close one
    rule's effective_to rather than rewrite either rule's logic.
    """

    left: RuleInterval
    right: RuleInterval
    overlap_start: date
    overlap_end: date

    @property
    def codes(self) -> tuple[str, str]:
        return (self.left.code, self.right.code)

    def describe(self) -> str:
        return (
            f"{self.left.code} vs {self.right.code} "
            f"[{_format_bound(self.overlap_start)}..{_format_bound(self.overlap_end)}]"
        )


class RuleConflictError(Exception):
    """
    Raised by validate_no_conflicts() to block a publish.

    Carries the conflicts as structured data, not only as a message string, so
    an API handler can serialise them into a 409 response body the author can
    act on instead of re-parsing prose out of an exception.
    """

    def __init__(self, conflicts: Sequence[RuleConflict]) -> None:
        self.conflicts = tuple(conflicts)
        detail = "; ".join(conflict.describe() for conflict in self.conflicts)
        super().__init__(f"{len(self.conflicts)} rule conflict(s): {detail}")


def _wildcard_match(left: object, right: object) -> bool:
    """
    Do two values of a nullable scope column overlap, where NULL means "any"?

    All four cases in one expression: equal values overlap, and a NULL on
    either side overlaps anything at all — including another NULL.
    """
    return left is None or right is None or left == right


def _scope_overlaps(left: RuleInterval, right: RuleInterval) -> bool:
    """
    Do the two rules share any ground on the non-time axes?

    workflow_step first because it is a plain equality test on a NOT NULL
    column — the cheapest check and the one that eliminates the most pairs.
    `and` short-circuits, so a mismatch there costs exactly one comparison.
    """
    return (
        left.workflow_step == right.workflow_step
        and _wildcard_match(left.tenant_id, right.tenant_id)
        and _wildcard_match(left.payer, right.payer)
    )


def _time_overlap(
    left: RuleInterval, right: RuleInterval
) -> tuple[date, date] | None:
    """
    The dates both rules are in force, or None if they never coincide.

    Latest start, earliest end. If that leaves start after end, the ranges are
    disjoint. Two comparisons cover partial overlap in either direction, full
    containment, and single-day touching — no case enumeration needed.
    """
    start = max(left.start, right.start)
    end = min(left.end, right.end)
    return (start, end) if start <= end else None


def _conflict(
    left: RuleInterval, right: RuleInterval
) -> RuleConflict | None:
    """
    The full definition of a conflict, as five cheapest-first guards.

    Same-code first (a rule never conflicts with itself), then the scope axes,
    then time, then the two tests that separate a genuine contradiction from
    ordinary precedence: equal specificity, and differing handling.

    The pair is stored in code order so the identical clash always reports the
    same way round. Without that, output would depend on which rule the caller
    happened to pass first, and diffing two audit runs would show phantom
    changes.
    """
    if left.code == right.code:
        return None
    if not _scope_overlaps(left, right):
        return None

    window = _time_overlap(left, right)
    if window is None:
        return None

    if specificity(left) != specificity(right):
        return None
    if left.handling.strip() == right.handling.strip():
        return None

    first, second = sorted((left, right), key=lambda interval: interval.code)
    return RuleConflict(
        left=first,
        right=second,
        overlap_start=window[0],
        overlap_end=window[1],
    )


def _sweep(intervals: list[RuleInterval]) -> list[RuleConflict]:
    """
    Sweep-line pass over one workflow_step's rules.

    Sorting by start date buys the key invariant: anything still in `active`
    began at or before the current rule. Drop whatever ended before the current
    rule starts, and every survivor is guaranteed to overlap it in time — so
    the time test is already answered and only the other axes need checking.

    O(n log n) for the sort plus one pass, and output-sensitive: the work scales
    with the number of overlaps actually present, which is the best possible,
    since each one has to be reported.
    """
    ordered = sorted(intervals, key=lambda interval: (interval.start, interval.code))
    conflicts: list[RuleConflict] = []
    active: list[RuleInterval] = []

    for current in ordered:
        active = [
            interval for interval in active if interval.end >= current.start
        ]
        for earlier in active:
            found = _conflict(earlier, current)
            if found is not None:
                conflicts.append(found)
        active.append(current)

    return conflicts


def detect_conflicts(
    intervals: Iterable[RuleInterval],
) -> tuple[RuleConflict, ...]:
    """
    Every conflicting pair in a whole set of rules — pure logic, no database.

    Partition on workflow_step, then sweep each bucket. Rules in different
    steps can never conflict, so comparing them is wasted work, and hashing
    them apart is O(1) per rule.

    Only workflow_step can be partitioned this way: it is NOT NULL with no
    "any" value. tenant and payer are nullable, and a NULL-payer rule belongs
    in every payer's bucket — partitioning on those would silently discard real
    conflicts. Equality dimensions get hashed, ordered dimensions get sorted.
    """
    buckets: dict[str, list[RuleInterval]] = defaultdict(list)
    for interval in intervals:
        buckets[interval.workflow_step].append(interval)

    conflicts: list[RuleConflict] = []
    for step in sorted(buckets):
        conflicts.extend(_sweep(buckets[step]))
    return tuple(conflicts)


def _sibling_queryset(rule: Rule) -> QuerySet[Rule]:
    """
    The active rules that could possibly clash with `rule`.

    Built conditionally, because wildcards are asymmetric. A rule scoped to
    payer "Daman" can only clash with Daman rules or payer-agnostic ones, so
    the filter narrows. A payer-agnostic rule can clash with EVERY payer, so
    no payer filter is applied at all. Hard-coding either shape would miss real
    conflicts without any error to show for it.

    An unsaved rule is a first-class input here — that is what lets WP-106
    check a learned rule before committing it. Note Rule.id carries
    default=uuid.uuid4, so an unsaved instance already has a pk; excluding it
    is harmless because no row holds that id yet. The None guard covers models
    without a client-side default rather than this one.
    """
    filters = Q(workflow_step=rule.workflow_step)

    if rule.tenant_id is not None:
        filters &= Q(tenant_id=rule.tenant_id) | Q(tenant_id__isnull=True)
    if rule.payer:
        filters &= (
            Q(payer=rule.payer) | Q(payer__isnull=True) | Q(payer="")
        )

    queryset = Rule.objects.filter(
        filters,
        status=RuleStatus.ACTIVE,
        deleted_at__isnull=True,
    )
    if rule.pk is not None:
        queryset = queryset.exclude(pk=rule.pk)
    return queryset


def find_conflicts_for(rule: Rule) -> tuple[RuleConflict, ...]:
    """
    Conflicts between ONE rule and everything already published — WP-105/106.

    One-against-many, so a straight linear pass is the right algorithm; the
    sweep line exists for many-against-many and would be pure overhead here.
    Two entry points, two algorithms, chosen by the shape of the question.

    .iterator() streams rows rather than caching the whole result set, which
    keeps memory flat when a payer-agnostic rule pulls in a large sibling set.
    """
    proposed = RuleInterval.from_rule(rule)
    conflicts = [
        found
        for sibling in _sibling_queryset(rule).iterator()
        if (found := _conflict(proposed, RuleInterval.from_rule(sibling)))
        is not None
    ]
    return tuple(sorted(conflicts, key=lambda conflict: conflict.codes))


def validate_no_conflicts(rule: Rule) -> None:
    """
    Publish gate. Returns silently or raises — nothing in between.

    services.py calls this inside the same transaction as the insert, and
    learned.py calls it before promoting a WP-106 rule. That second caller is
    the important one: a rule minted from a divergence has had no human review,
    so this is the only thing standing between the learning loop and a rule
    that contradicts a DHA regulation.
    """
    conflicts = find_conflicts_for(rule)
    if conflicts:
        raise RuleConflictError(conflicts)


def audit_ruleset(*, tenant_id: uuid.UUID | None = None) -> tuple[RuleConflict, ...]:
    """
    Sweep an entire published ruleset — the periodic health check.

    find_conflicts_for() only guards new rules; a ruleset can also drift into
    conflict without anyone touching it, when a previously distant
    effective_to arrives or a tenant starts using a payer that was dormant.
    Run this on a schedule and route the output to the same escalation queue
    matching.py feeds.
    """
    queryset = Rule.objects.filter(
        status=RuleStatus.ACTIVE, deleted_at__isnull=True
    )
    if tenant_id is not None:
        queryset = queryset.filter(
            Q(tenant_id=tenant_id) | Q(tenant_id__isnull=True)
        )
    return detect_conflicts(
        RuleInterval.from_rule(rule) for rule in queryset.iterator()
    )
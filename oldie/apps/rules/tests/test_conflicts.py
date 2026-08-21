"""
Authoring-time conflict detection — apps/rules/conflicts.py.

The model under test: a rule is a box in four dimensions (tenant, payer,
workflow_step, effective-date interval). Two rules clash only where their boxes
overlap on every axis AND they tie on specificity AND they prescribe different
handling. Drop any one of those five conditions and the detector is wrong in a
specific, nameable way, so each gets a test in both directions.

Pure logic, no database (databases = []). RuleInterval is deliberately not a
Django model — detection has to run on a rule that does not exist as a row yet,
which is the WP-106 case: check the learned rule BEFORE committing it.

Two algorithms are tested against each other. _sweep() is O(n log n) sweep-line
over date intervals; the obvious O(n^2) all-pairs loop is written here in the
test as an oracle. The optimisation is only worth having if it is exactly
equivalent, and the interesting failure mode of a sweep line — dropping an
interval from the active set one comparison too early — produces missing
conflicts that no hand-written example is likely to cover. Randomised
cross-checking against the naive implementation is how that class of bug gets
found. Seeds are fixed, so a failure is reproducible rather than flaky.
"""
from __future__ import annotations

import itertools
import random
import uuid
from datetime import date

from django.test import SimpleTestCase

from apps.common.enums import WorkflowStep
from apps.rules.conflicts import (
    RuleConflict,
    RuleConflictError,
    RuleInterval,
    _conflict,
    _scope_overlaps,
    _sweep,
    _time_overlap,
    _wildcard_match,
    detect_conflicts,
)
from apps.rules.models import Rule

TENANT_A = uuid.UUID("11111111-1111-1111-1111-111111111111")
TENANT_B = uuid.UUID("22222222-2222-2222-2222-222222222222")

OPEN_START = date.min
OPEN_END = date.max


def interval(
    code: str,
    *,
    start: date = OPEN_START,
    end: date = OPEN_END,
    handling: str = "Approve",
    condition: str = "",
    payer: str | None = None,
    tenant_id: uuid.UUID | None = None,
    workflow_step: str = WorkflowStep.PRE_AUTHORIZATION,
) -> RuleInterval:
    return RuleInterval(
        code=code,
        workflow_step=workflow_step,
        handling=handling,
        condition=condition,
        start=start,
        end=end,
        tenant_id=tenant_id,
        payer=payer,
    )


def brute_force(intervals: list[RuleInterval]) -> set[tuple[str, str, date, date]]:
    """
    The O(n^2) oracle: every unordered pair, tested directly.

    Obviously correct by construction and far too slow for a real ruleset, which
    is the entire justification for the sweep line. Reducing each conflict to a
    comparable tuple lets the two algorithms be compared as sets, since neither
    guarantees discovery order.
    """
    found = set()
    for left, right in itertools.combinations(intervals, 2):
        conflict = _conflict(left, right)
        if conflict is not None:
            found.add(
                (
                    conflict.left.code,
                    conflict.right.code,
                    conflict.overlap_start,
                    conflict.overlap_end,
                )
            )
    return found


def as_tuples(conflicts) -> set[tuple[str, str, date, date]]:
    return {
        (c.left.code, c.right.code, c.overlap_start, c.overlap_end) for c in conflicts
    }


class WildcardMatchTests(SimpleTestCase):
    """
    NULL means "any" on the nullable scope columns, so overlap is not equality.
    All four cases in one expression, and each one is a real rule shape.
    """

    databases = []

    def test_all_four_cases(self):
        self.assertTrue(_wildcard_match("Daman", "Daman"))
        self.assertFalse(_wildcard_match("Daman", "Thiqa"))
        self.assertTrue(_wildcard_match(None, "Daman"), "NULL applies to every payer")
        self.assertTrue(_wildcard_match("Daman", None))
        self.assertTrue(_wildcard_match(None, None), "two agnostic rules do overlap")


class TimeOverlapTests(SimpleTestCase):
    """
    Interval intersection: latest start, earliest end, empty if start > end.

    Two comparisons cover partial overlap either way, full containment, and
    single-day touching. The boundary cases are where interval code goes wrong,
    so they are enumerated explicitly rather than trusted.
    """

    databases = []

    def test_partial_overlap_in_both_directions(self):
        early = interval("A", start=date(2026, 1, 1), end=date(2026, 6, 30))
        late = interval("B", start=date(2026, 4, 1), end=date(2026, 12, 31))

        self.assertEqual(
            _time_overlap(early, late), (date(2026, 4, 1), date(2026, 6, 30))
        )
        self.assertEqual(
            _time_overlap(late, early),
            (date(2026, 4, 1), date(2026, 6, 30)),
            "intersection is symmetric",
        )

    def test_full_containment(self):
        outer = interval("A", start=date(2026, 1, 1), end=date(2026, 12, 31))
        inner = interval("B", start=date(2026, 3, 1), end=date(2026, 4, 30))
        self.assertEqual(
            _time_overlap(outer, inner), (date(2026, 3, 1), date(2026, 4, 30))
        )

    def test_disjoint_ranges_do_not_overlap(self):
        first = interval("A", start=date(2026, 1, 1), end=date(2026, 3, 31))
        second = interval("B", start=date(2026, 4, 1), end=date(2026, 6, 30))
        self.assertIsNone(_time_overlap(first, second))

    def test_touching_on_a_single_day_is_an_overlap(self):
        """
        Bounds are inclusive: a rule effective_to 2026-03-31 and one effective_from
        2026-03-31 are both in force on that day, so a case decided that day sees
        both. Treating this as disjoint would leave a real one-day conflict
        undetected — an off-by-one with a patient on the other end of it.
        """
        first = interval("A", start=date(2026, 1, 1), end=date(2026, 3, 31))
        second = interval("B", start=date(2026, 3, 31), end=date(2026, 6, 30))
        self.assertEqual(
            _time_overlap(first, second), (date(2026, 3, 31), date(2026, 3, 31))
        )

    def test_unbounded_intervals_overlap_everything(self):
        always = interval("A")
        bounded = interval("B", start=date(2026, 1, 1), end=date(2026, 6, 30))
        self.assertEqual(
            _time_overlap(always, bounded), (date(2026, 1, 1), date(2026, 6, 30))
        )

    def test_open_ended_rule(self):
        """effective_to NULL becomes date.max — in force indefinitely."""
        open_ended = interval("A", start=date(2026, 1, 1))
        later = interval("B", start=date(2030, 1, 1))
        self.assertEqual(_time_overlap(open_ended, later), (date(2030, 1, 1), OPEN_END))


class ScopeOverlapTests(SimpleTestCase):
    databases = []

    def test_different_workflow_step_never_overlaps(self):
        """
        A NOT NULL column with no "any" value, which is why detect_conflicts can
        safely hash-partition on it and cannot partition on the nullable ones.
        """
        self.assertFalse(
            _scope_overlaps(
                interval("A", workflow_step=WorkflowStep.PRE_AUTHORIZATION),
                interval("B", workflow_step=WorkflowStep.ELIGIBILITY),
            )
        )

    def test_different_tenant_never_overlaps(self):
        self.assertFalse(
            _scope_overlaps(
                interval("A", tenant_id=TENANT_A), interval("B", tenant_id=TENANT_B)
            )
        )

    def test_global_rule_overlaps_a_tenant_rule(self):
        """Multi-tenancy in one assertion: a global rule reaches into every tenant."""
        self.assertTrue(
            _scope_overlaps(interval("A", tenant_id=None), interval("B", tenant_id=TENANT_A))
        )


class ConflictDefinitionTests(SimpleTestCase):
    """
    The five guards in _conflict(), each tested in both directions.
    """

    databases = []

    def test_a_rule_never_conflicts_with_itself(self):
        same = interval("SAME", handling="Approve")
        other = interval("SAME", handling="Deny")
        self.assertIsNone(_conflict(same, other), "same code is the same rule")

    def test_overlapping_tied_and_disagreeing_is_a_conflict(self):
        found = _conflict(
            interval("A", payer="Daman", handling="Approve"),
            interval("B", payer="Daman", handling="Deny"),
        )
        self.assertIsNotNone(found)
        self.assertEqual(found.codes, ("A", "B"))

    def test_same_handling_is_agreement_not_conflict(self):
        self.assertIsNone(
            _conflict(
                interval("A", payer="Daman", handling="Approve"),
                interval("B", payer="Daman", handling="Approve"),
            )
        )

    def test_handling_differing_only_by_whitespace_is_agreement(self):
        self.assertIsNone(
            _conflict(
                interval("A", payer="Daman", handling="Approve"),
                interval("B", payer="Daman", handling="  Approve\n"),
            )
        )

    def test_unequal_specificity_is_precedence_not_conflict(self):
        """
        A payer-specific rule versus a payer-agnostic one: precedence already
        decides, so there is nothing to escalate.
        """
        self.assertIsNone(
            _conflict(
                interval("SPECIFIC", payer="Daman", handling="Deny"),
                interval("GLOBAL", payer=None, handling="Approve"),
            )
        )

    def test_equal_specificity_via_different_dimensions_still_ties(self):
        """
        Specificity is a count, not a pattern. Narrowed-by-payer and
        narrowed-by-condition both score 1, so they tie and can genuinely
        conflict — matching.py would rank them equal at runtime, and this check
        exists precisely to agree with matching.py.
        """
        found = _conflict(
            interval("BY-PAYER", payer="Daman", handling="Approve"),
            interval("BY-CONDITION", condition="age > 65", handling="Deny"),
        )
        self.assertIsNotNone(found)

    def test_disjoint_dates_are_not_a_conflict(self):
        """Rule succession: close one, open the next. The normal, correct pattern."""
        self.assertIsNone(
            _conflict(
                interval("OLD", start=date(2025, 1, 1), end=date(2025, 12, 31), handling="Approve"),
                interval("NEW", start=date(2026, 1, 1), handling="Deny"),
            )
        )

    def test_pair_order_is_normalised_by_code(self):
        """
        The same clash must report identically regardless of argument order,
        otherwise diffing two audit runs shows phantom changes.
        """
        left = interval("ZEBRA", payer="Daman", handling="Approve")
        right = interval("ALPHA", payer="Daman", handling="Deny")

        self.assertEqual(_conflict(left, right).codes, ("ALPHA", "ZEBRA"))
        self.assertEqual(_conflict(right, left).codes, ("ALPHA", "ZEBRA"))

    def test_conflict_reports_the_overlap_window(self):
        """
        The window is the fix instruction: usually the right answer is to close
        one rule's effective_to, not to rewrite either rule's logic.
        """
        found = _conflict(
            interval("A", start=date(2026, 1, 1), end=date(2026, 6, 30), payer="Daman", handling="Approve"),
            interval("B", start=date(2026, 4, 1), end=date(2026, 12, 31), payer="Daman", handling="Deny"),
        )
        self.assertEqual(found.overlap_start, date(2026, 4, 1))
        self.assertEqual(found.overlap_end, date(2026, 6, 30))


class SweepLineEquivalenceTests(SimpleTestCase):
    """
    The sweep line must find exactly what all-pairs finds — no more, no fewer.

    This is metamorphic testing: rather than asserting a hand-computed expected
    output, it asserts a relationship between two implementations of the same
    specification. It catches the bugs hand-written examples miss, especially the
    signature sweep-line error of evicting an interval from the active set one
    comparison too early, which silently loses conflicts on inputs nobody
    thought to write down.
    """

    databases = []

    def _random_intervals(self, rng: random.Random, count: int) -> list[RuleInterval]:
        """
        Generated to maximise collisions, not realism: a small pool of payers,
        tenants and dates so overlaps and specificity ties happen constantly.
        Uniformly random dates over decades would almost never overlap and the
        test would pass while exercising nothing.
        """
        payers = [None, "Daman", "Thiqa"]
        tenants = [None, TENANT_A, TENANT_B]
        handlings = ["Approve", "Deny", "Docs"]
        steps = [WorkflowStep.PRE_AUTHORIZATION, WorkflowStep.ELIGIBILITY]
        days = [date(2026, 1, 1), date(2026, 3, 1), date(2026, 6, 1), date(2026, 9, 1)]

        intervals = []
        for index in range(count):
            start = rng.choice(days + [OPEN_START])
            end = rng.choice(days + [OPEN_END])
            if start > end:
                start, end = end, start
            intervals.append(
                interval(
                    f"R-{index:03d}",
                    start=start,
                    end=end,
                    handling=rng.choice(handlings),
                    condition=rng.choice(["", "age > 65"]),
                    payer=rng.choice(payers),
                    tenant_id=rng.choice(tenants),
                    workflow_step=rng.choice(steps),
                )
            )
        return intervals

    def test_sweep_matches_brute_force_on_random_rulesets(self):
        for seed in range(40):
            rng = random.Random(seed)
            intervals = self._random_intervals(rng, rng.randint(2, 25))

            with self.subTest(seed=seed, size=len(intervals)):
                self.assertEqual(
                    as_tuples(detect_conflicts(intervals)),
                    brute_force(intervals),
                    "sweep line disagrees with all-pairs oracle",
                )

    def test_sweep_matches_brute_force_on_dense_overlaps(self):
        """
        The adversarial shape for a sweep line: every rule in force on every day,
        so the active set never shrinks and eviction logic is under maximum
        pressure.
        """
        for seed in range(15):
            rng = random.Random(1000 + seed)
            intervals = [
                interval(
                    f"D-{i:03d}",
                    start=OPEN_START,
                    end=OPEN_END,
                    handling=rng.choice(["Approve", "Deny"]),
                    payer=rng.choice([None, "Daman"]),
                )
                for i in range(12)
            ]
            with self.subTest(seed=seed):
                self.assertEqual(
                    as_tuples(detect_conflicts(intervals)), brute_force(intervals)
                )

    def test_detection_is_order_independent(self):
        """
        Shuffling the input must not change the result. The sweep sorts
        internally, so this pins down that the sort key is total and that no
        conflict depends on arrival order.
        """
        rng = random.Random(99)
        intervals = self._random_intervals(rng, 18)
        expected = as_tuples(detect_conflicts(intervals))

        for shuffle_seed in range(10):
            shuffled = list(intervals)
            random.Random(shuffle_seed).shuffle(shuffled)
            with self.subTest(shuffle_seed=shuffle_seed):
                self.assertEqual(as_tuples(detect_conflicts(shuffled)), expected)

    def test_partitioning_by_workflow_step_loses_nothing(self):
        """
        detect_conflicts hash-partitions on workflow_step for speed. The oracle
        does not partition at all, so agreement proves the optimisation is
        conflict-preserving — and that it was applied only to the one dimension
        where it is safe (NOT NULL, no wildcard).
        """
        rng = random.Random(7)
        intervals = self._random_intervals(rng, 24)
        steps = {i.workflow_step for i in intervals}

        self.assertGreater(len(steps), 1, "precondition: both steps present")
        self.assertEqual(as_tuples(detect_conflicts(intervals)), brute_force(intervals))

    def test_no_conflict_is_reported_across_workflow_steps(self):
        conflicts = detect_conflicts(
            [
                interval("A", workflow_step=WorkflowStep.PRE_AUTHORIZATION, handling="Approve"),
                interval("B", workflow_step=WorkflowStep.ELIGIBILITY, handling="Deny"),
            ]
        )
        self.assertEqual(conflicts, ())

    def test_sweep_directly_on_a_known_chain(self):
        """
        A hand-built case with a known answer, as a sanity anchor for the
        randomised tests: A overlaps B, B overlaps C, A does not reach C.
        """
        chain = [
            interval("A", start=date(2026, 1, 1), end=date(2026, 3, 31), handling="Approve"),
            interval("B", start=date(2026, 3, 1), end=date(2026, 6, 30), handling="Deny"),
            interval("C", start=date(2026, 6, 1), end=date(2026, 9, 30), handling="Docs"),
        ]
        pairs = {c.codes for c in _sweep(chain)}
        self.assertEqual(pairs, {("A", "B"), ("B", "C")})

    def test_empty_and_single_inputs(self):
        self.assertEqual(detect_conflicts([]), ())
        self.assertEqual(detect_conflicts([interval("ONLY")]), ())


class RuleIntervalProjectionTests(SimpleTestCase):
    """
    RuleInterval.from_rule() is the boundary where None becomes a sentinel.

    Doing it once here is what keeps every downstream comparison a plain date
    comparison with no None-checks scattered through the algorithm.
    """

    databases = []

    def _rule(self, **overrides) -> Rule:
        fields = {
            "code": "R-1",
            "workflow_step": WorkflowStep.PRE_AUTHORIZATION,
            "scope": "Lumbar MRI",
            "condition": "",
            "handling": "Approve",
            "provenance": "test",
        }
        fields.update(overrides)
        return Rule(**fields)

    def test_null_dates_become_sentinels(self):
        projected = RuleInterval.from_rule(
            self._rule(effective_from=None, effective_to=None)
        )
        self.assertEqual(projected.start, OPEN_START)
        self.assertEqual(projected.end, OPEN_END)

    def test_real_dates_are_preserved(self):
        projected = RuleInterval.from_rule(
            self._rule(effective_from=date(2026, 1, 1), effective_to=date(2026, 12, 31))
        )
        self.assertEqual(projected.start, date(2026, 1, 1))
        self.assertEqual(projected.end, date(2026, 12, 31))

    def test_empty_payer_folds_to_none(self):
        """
        Both spellings of payer-agnostic must project identically, matching the
        truthiness test specificity() uses. If they diverged, `payer=""` would be
        treated as a narrowed dimension and its conflicts would go unreported.
        """
        self.assertIsNone(RuleInterval.from_rule(self._rule(payer="")).payer)
        self.assertIsNone(RuleInterval.from_rule(self._rule(payer=None)).payer)
        self.assertEqual(
            RuleInterval.from_rule(self._rule(payer="Daman")).payer, "Daman"
        )

    def test_works_on_an_unsaved_rule(self):
        """
        The WP-106 requirement: a learned rule must be checkable before it
        becomes a row, because after insertion is too late to refuse it.
        """
        projected = RuleInterval.from_rule(self._rule(code="LEARNED-1"))
        self.assertEqual(projected.code, "LEARNED-1")


class RuleConflictErrorTests(SimpleTestCase):
    """
    The exception carries structured data, not just prose, so config/exceptions.py
    can render a 409 body naming both rules and the exact overlap window. A
    reviewer who has to re-parse dates out of an error string cannot act on it.
    """

    databases = []

    def test_error_exposes_conflicts_as_data(self):
        conflict = RuleConflict(
            left=interval("A", handling="Approve"),
            right=interval("B", handling="Deny"),
            overlap_start=date(2026, 1, 1),
            overlap_end=date(2026, 6, 30),
        )
        error = RuleConflictError([conflict])

        self.assertEqual(len(error.conflicts), 1)
        self.assertEqual(error.conflicts[0].codes, ("A", "B"))
        self.assertIn("A vs B", str(error))

    def test_sentinel_dates_render_as_words(self):
        """
        "always..open" rather than "0001-01-01..9999-12-31", which reads as data
        corruption to whoever opens the ticket.
        """
        error = RuleConflictError(
            [
                RuleConflict(
                    left=interval("A"),
                    right=interval("B"),
                    overlap_start=OPEN_START,
                    overlap_end=OPEN_END,
                )
            ]
        )
        self.assertIn("always", str(error))
        self.assertIn("open", str(error))

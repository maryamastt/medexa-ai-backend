"""
WP-105 precedence, tie-breaking and escalation — the pure logic half.

matching.py has four steps: narrow in SQL, evaluate conditions, rank by
specificity, detect conflicts. Only the first needs a database. The other three
are functions over plain data, and this module tests them with unsaved Rule
instances and no database at all (databases = []).

Unsaved model instances are the right test double here. A hand-written stub
class would drift from the real model's field names and defaults, and a saved
row would buy nothing except a round trip: specificity() reads exactly three
attributes and _rank/_find_conflicts read two more. Constructing Rule(...)
without .save() gives real field semantics — including `payer=""` behaving
differently from `payer=None`, which is a distinction these tests depend on —
for the cost of an object allocation.

The escalation tests are the ones that matter most. LLD §3.5 requires that two
equally-specific rules which disagree go to a human, and the failure mode of
getting this wrong is silent: the engine picks whichever row Postgres returned
first and nobody ever learns a coin was flipped.
"""
from __future__ import annotations

import uuid

from django.test import SimpleTestCase

from apps.common.enums import WorkflowStep
from apps.rules.matching import (
    MatchResult,
    RuleMatch,
    RuleSkip,
    _evaluate,
    _find_conflicts,
    _rank,
)
from apps.rules.models import Rule
from apps.rules.selectors import RuleContext, specificity

TENANT_A = uuid.UUID("11111111-1111-1111-1111-111111111111")
TENANT_B = uuid.UUID("22222222-2222-2222-2222-222222222222")


def make_rule(
    code: str,
    *,
    tenant_id: uuid.UUID | None = None,
    payer: str | None = None,
    condition: str = "",
    handling: str = "Docs required",
    workflow_step: str = WorkflowStep.PRE_AUTHORIZATION,
) -> Rule:
    """
    An unsaved Rule carrying only the fields the ranking logic reads.

    Never saved on purpose — see the module docstring. Kept as a helper so the
    tests below read as statements about precedence rather than as walls of
    keyword arguments.
    """
    return Rule(
        code=code,
        tenant_id=tenant_id,
        payer=payer,
        condition=condition,
        handling=handling,
        workflow_step=workflow_step,
        scope="Lumbar MRI",
        provenance="test",
    )


class SpecificityTests(SimpleTestCase):
    """
    The precedence score itself: how many dimensions a rule was narrowed on.

    This number is the total order the whole engine ranks by, and conflicts.py
    imports the same function so authoring-time checks agree with runtime
    behaviour. Two different notions of "equally specific" would let a rule pass
    review and then escalate on every single case.
    """

    databases = []

    def test_score_counts_narrowed_dimensions(self):
        self.assertEqual(specificity(make_rule("R")), 0)
        self.assertEqual(specificity(make_rule("R", tenant_id=TENANT_A)), 1)
        self.assertEqual(specificity(make_rule("R", payer="Daman")), 1)
        self.assertEqual(specificity(make_rule("R", condition="age > 5")), 1)
        self.assertEqual(
            specificity(make_rule("R", tenant_id=TENANT_A, payer="Daman")), 2
        )
        self.assertEqual(
            specificity(
                make_rule(
                    "R", tenant_id=TENANT_A, payer="Daman", condition="age > 5"
                )
            ),
            3,
        )

    def test_payer_specific_outranks_payer_agnostic(self):
        """WP-105's headline precedence rule, stated directly."""
        self.assertGreater(
            specificity(make_rule("SPECIFIC", payer="Daman")),
            specificity(make_rule("DEFAULT")),
        )

    def test_empty_payer_string_scores_as_agnostic(self):
        """
        `payer=""` and `payer=None` are two spellings of "applies to every
        payer", and both must score 0. specificity() uses a truthiness test
        rather than an `is not None` check for exactly this reason, and
        conflicts.py folds "" into None to stay consistent. If these diverged, a
        rule saved with an empty string would outrank an identical rule saved
        with NULL — precedence decided by a data-entry accident.
        """
        self.assertEqual(specificity(make_rule("R", payer="")), 0)
        self.assertEqual(specificity(make_rule("R", payer=None)), 0)

    def test_blank_condition_scores_as_unnarrowed(self):
        for blank in ("", "   "):
            with self.subTest(condition=repr(blank)):
                self.assertEqual(specificity(make_rule("R", condition=blank)), 0)

    def test_scores_anything_with_the_right_shape(self):
        """
        specificity() is annotated against the _Scoreable Protocol — structural
        typing, so Rule and AdmissionRule both qualify without sharing a base
        class they have no business sharing (they are deliberately separate
        tables, LLD pp.41-44). This proves the function really does depend only
        on that shape: an object that is not a Django model at all scores fine.
        """

        class NotAModel:
            tenant_id = TENANT_A
            payer = "Daman"
            condition = "age > 5"

        self.assertEqual(specificity(NotAModel()), 3)


class RankingTests(SimpleTestCase):
    """
    _rank() must produce a TOTAL order, not merely a sorted-by-specificity list.

    Every Medexa decision has to replay identically years later. Sorting on
    specificity alone leaves equally-specific rules in whatever order Postgres
    returned, which can differ between two runs of the same query — so the
    alphabetical tiebreaker is an audit requirement, not tidiness.
    """

    databases = []

    def test_most_specific_first(self):
        low = RuleMatch(make_rule("LOW"), 0)
        high = RuleMatch(make_rule("HIGH"), 3)
        mid = RuleMatch(make_rule("MID"), 1)

        self.assertEqual(
            [m.code for m in _rank([low, high, mid])], ["HIGH", "MID", "LOW"]
        )

    def test_ties_break_alphabetically_by_code(self):
        matches = [
            RuleMatch(make_rule("MEDEXA-Z"), 2),
            RuleMatch(make_rule("MEDEXA-A"), 2),
            RuleMatch(make_rule("MEDEXA-M"), 2),
        ]
        self.assertEqual(
            [m.code for m in _rank(matches)], ["MEDEXA-A", "MEDEXA-M", "MEDEXA-Z"]
        )

    def test_ranking_is_stable_across_input_permutations(self):
        """
        The determinism property itself. Every permutation of the same rules
        must yield byte-identical ordering — that is what "total order" buys and
        what makes a replay meaningful.
        """
        import itertools

        matches = [
            RuleMatch(make_rule("B"), 2),
            RuleMatch(make_rule("A"), 2),
            RuleMatch(make_rule("C"), 1),
            RuleMatch(make_rule("D"), 3),
        ]
        expected = [m.code for m in _rank(matches)]

        for permutation in itertools.permutations(matches):
            self.assertEqual([m.code for m in _rank(list(permutation))], expected)

    def test_ranking_does_not_mutate_its_input(self):
        """sorted() not .sort() — the caller's list is data, not scratch space."""
        matches = [RuleMatch(make_rule("B"), 1), RuleMatch(make_rule("A"), 2)]
        before = list(matches)
        _rank(matches)
        self.assertEqual(matches, before)

    def test_empty_input(self):
        self.assertEqual(_rank([]), [])


class ConflictDetectionTests(SimpleTestCase):
    """
    LLD §3.5 escalation: equally specific rules that disagree go to a human.

    Two independent conditions, and both halves need testing in both directions,
    because each wrong answer is a distinct production failure. Flagging
    precedence as a conflict floods the escalation queue until humans stop
    reading it. Failing to flag a real conflict means a coin flip decided a
    patient's authorization.
    """

    databases = []

    def test_equal_specificity_and_different_handling_conflicts(self):
        tied = _rank(
            [
                RuleMatch(make_rule("A", payer="Daman", handling="Approve"), 1),
                RuleMatch(make_rule("B", payer="Daman", handling="Deny"), 1),
            ]
        )
        self.assertEqual({m.code for m in _find_conflicts(tied)}, {"A", "B"})

    def test_equal_specificity_but_same_handling_is_not_a_conflict(self):
        """They agree. Nothing for a human to decide."""
        tied = _rank(
            [
                RuleMatch(make_rule("A", handling="Docs required"), 1),
                RuleMatch(make_rule("B", handling="Docs required"), 1),
            ]
        )
        self.assertEqual(_find_conflicts(tied), [])

    def test_handling_comparison_ignores_surrounding_whitespace(self):
        """
        "Approve" and "Approve\\n" are the same instruction typed by two people.
        Treating them as a disagreement would escalate on formatting.
        """
        tied = _rank(
            [
                RuleMatch(make_rule("A", handling="Approve"), 1),
                RuleMatch(make_rule("B", handling="  Approve\n"), 1),
            ]
        )
        self.assertEqual(
            [m.code for m in tied], ["A", "B"], "precondition: both ranked"
        )
        self.assertEqual(
            {m.handling.strip() for m in tied},
            {"Approve"},
            "handling differs only by whitespace",
        )

    def test_different_specificity_is_precedence_not_conflict(self):
        """
        A payer-specific Deny beating a global Approve is the system working.
        Only the top tier can conflict.
        """
        ranked = _rank(
            [
                RuleMatch(make_rule("SPECIFIC", payer="Daman", handling="Deny"), 2),
                RuleMatch(make_rule("GLOBAL", handling="Approve"), 0),
            ]
        )
        self.assertEqual(_find_conflicts(ranked), [])
        self.assertEqual(ranked[0].code, "SPECIFIC")

    def test_only_the_top_tier_is_considered(self):
        """
        Two lower-tier rules disagreeing with each other is irrelevant — a more
        specific rule already won. Flagging them would bury the real conflicts.
        """
        ranked = _rank(
            [
                RuleMatch(make_rule("WINNER", handling="Approve"), 3),
                RuleMatch(make_rule("LOSER-A", handling="Deny"), 1),
                RuleMatch(make_rule("LOSER-B", handling="Approve"), 1),
            ]
        )
        self.assertEqual(_find_conflicts(ranked), [])

    def test_three_way_conflict_reports_all_three(self):
        """
        Partial reporting would send a reviewer to close two rules and leave the
        case still escalating on the third.
        """
        tied = _rank(
            [
                RuleMatch(make_rule("A", handling="Approve"), 1),
                RuleMatch(make_rule("B", handling="Deny"), 1),
                RuleMatch(make_rule("C", handling="Partial"), 1),
            ]
        )
        self.assertEqual({m.code for m in _find_conflicts(tied)}, {"A", "B", "C"})

    def test_single_match_never_conflicts(self):
        self.assertEqual(_find_conflicts([RuleMatch(make_rule("ONLY"), 1)]), [])

    def test_empty_input(self):
        self.assertEqual(_find_conflicts([]), [])


class MatchResultTests(SimpleTestCase):
    """
    MatchResult.winner is where escalation is actually enforced.

    The property returns None when conflicting is non-empty. That is the line of
    code standing between "a human decides" and "row order decides", so it gets
    tested directly rather than only through match_rules().
    """

    databases = []

    def test_winner_is_the_most_specific_match(self):
        result = MatchResult(
            matches=(RuleMatch(make_rule("HIGH"), 3), RuleMatch(make_rule("LOW"), 0))
        )
        self.assertEqual(result.winner.code, "HIGH")
        self.assertFalse(result.needs_escalation)

    def test_conflict_suppresses_the_winner_entirely(self):
        """
        Even though matches is populated and ordered, there is deliberately no
        winner. Returning matches[0] here would be a coin flip wearing a
        deterministic costume.
        """
        conflicting = (
            RuleMatch(make_rule("A", handling="Approve"), 1),
            RuleMatch(make_rule("B", handling="Deny"), 1),
        )
        result = MatchResult(matches=conflicting, conflicting=conflicting)

        self.assertIsNone(result.winner)
        self.assertTrue(result.needs_escalation)
        self.assertEqual(len(result.matches), 2, "matches still reported for the human")

    def test_no_matches_means_no_winner_and_no_escalation(self):
        """
        "No rule applies" is a clean answer, not an error and not an escalation.
        """
        result = MatchResult()
        self.assertIsNone(result.winner)
        self.assertFalse(result.needs_escalation)

    def test_result_is_immutable(self):
        """
        frozen=True — a decision record that could be edited after the fact is
        not an audit record.
        """
        result = MatchResult(matches=(RuleMatch(make_rule("A"), 1),))
        with self.assertRaises(Exception):
            result.matches = ()


class EvaluateStepTests(SimpleTestCase):
    """
    _evaluate(): run each candidate's condition, sort into fired and unevaluable.

    The try/except in there is the most important safety decision in matching.py.
    One rule with a typo must not take down an unrelated claim's authorization —
    and must not silently count as passed either, because a rule that quietly
    disappears is how a payer requirement stops being enforced with nobody
    noticing. Skipped, named, and carried in the result.
    """

    databases = []

    def test_only_rules_whose_condition_fires_are_matched(self):
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION,
            payer="Daman",
            facts={"age": 70},
        )
        rules = [
            make_rule("FIRES", condition="age >= 65"),
            make_rule("DOES-NOT", condition="age < 18"),
            make_rule("ALWAYS", condition=""),
        ]

        matches, skipped = _evaluate(rules, context)

        self.assertEqual({m.code for m in matches}, {"FIRES", "ALWAYS"})
        self.assertEqual(skipped, [])

    def test_a_broken_condition_is_skipped_not_fatal(self):
        """
        BROKEN has a syntax error and MISSING names a fact this context does not
        carry. Neither may raise, and GOOD must still be matched — the whole
        point is that one bad rule cannot deny an unrelated claim.
        """
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION, facts={"age": 70}
        )
        rules = [
            make_rule("GOOD", condition="age >= 65"),
            make_rule("BROKEN", condition="age >="),
            make_rule("MISSING", condition="patient.height > 1"),
        ]

        matches, skipped = _evaluate(rules, context)

        self.assertEqual([m.code for m in matches], ["GOOD"])
        self.assertEqual({s.code for s in skipped}, {"BROKEN", "MISSING"})

    def test_skip_reason_names_the_error_type(self):
        """
        The reason string reaches the API response and the reviewer UI. It has to
        distinguish a syntax error from a missing fact, because those go to
        different people: one is a rule-authoring bug, the other means selectors
        and rule text have drifted apart.
        """
        context = RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION)
        _, skipped = _evaluate(
            [
                make_rule("SYNTAX", condition="age >="),
                make_rule("FACT", condition="age >= 65"),
            ],
            context,
        )
        reasons = {skip.code: skip.reason for skip in skipped}

        self.assertIn("ConditionSyntaxError", reasons["SYNTAX"])
        self.assertIn("ConditionEvaluationError", reasons["FACT"])

    def test_an_injection_attempt_is_skipped_and_named_as_a_security_error(self):
        """
        A stored rule containing a payload must not fire, must not crash the
        evaluation, and must be recorded as ConditionSecurityError specifically —
        that string is what makes the skip greppable and alertable rather than
        indistinguishable from a typo.
        """
        context = RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION)
        matches, skipped = _evaluate(
            [make_rule("EVIL", condition='__import__("os").system("x")')], context
        )

        self.assertEqual(matches, [])
        self.assertEqual(len(skipped), 1)
        self.assertIn("ConditionSecurityError", skipped[0].reason)

    def test_conditions_can_read_payer_and_workflow_step_directly(self):
        """
        RuleContext.as_mapping() folds payer and workflow_step in alongside the
        facts, so a condition can gate on them without them being duplicated
        into facts by every caller.
        """
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION,
            payer="Daman",
            facts={"age": 70},
        )
        matches, skipped = _evaluate(
            [make_rule("R", condition='payer == "Daman" and age >= 65')], context
        )

        self.assertEqual([m.code for m in matches], ["R"])
        self.assertEqual(skipped, [])

    def test_specificity_is_computed_once_per_match(self):
        """
        RuleMatch carries the score so ranking, conflict detection and the API
        response all read the same number. Recomputing it per consumer would be
        three chances to disagree.
        """
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION, payer="Daman"
        )
        matches, _ = _evaluate(
            [make_rule("R", tenant_id=TENANT_A, payer="Daman", condition="")], context
        )
        self.assertEqual(matches[0].specificity, 2)

    def test_evaluation_order_does_not_affect_the_outcome(self):
        """
        Facts are shared across the loop, so a rule that could mutate them would
        make results depend on candidate order. Reversing the input must produce
        the same set of matches and skips.
        """
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION, facts={"age": 70}
        )
        rules = [
            make_rule("A", condition="age >= 65"),
            make_rule("B", condition="age >="),
            make_rule("C", condition=""),
        ]

        forward_matches, forward_skips = _evaluate(rules, context)
        reverse_matches, reverse_skips = _evaluate(list(reversed(rules)), context)

        self.assertEqual(
            {m.code for m in forward_matches}, {m.code for m in reverse_matches}
        )
        self.assertEqual({s.code for s in forward_skips}, {s.code for s in reverse_skips})


class RuleSkipTests(SimpleTestCase):
    databases = []

    def test_skip_is_immutable(self):
        skip = RuleSkip(code="A", reason="ConditionSyntaxError: boom")
        with self.assertRaises(Exception):
            skip.code = "B"

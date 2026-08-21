"""
Outcome combination and layer orchestration — apps/rules/evaluation.py.

Two things are tested here, both without a database.

combine_outcomes() folds many verdicts into one by worst-wins. The module
docstring claims that operation is commutative and therefore that the final
verdict does not depend on the order layers happened to run in. That is an
algebraic claim, so it gets an algebraic test: worst-wins over
{Pass, Warning, Fail} forms a commutative monoid, and the three laws
(associativity, commutativity, identity) are asserted exhaustively over the
whole domain. The domain has three elements, so "exhaustively" means 27 triples
— cheap, and stronger than any number of hand-picked examples.

This matters beyond tidiness. If combining were not associative, the verdict
would depend on how layers were grouped; if not commutative, on their order.
Either one turns "Medexa denied this claim" into a statement that cannot be
reproduced, and reproducibility is the whole reason a regulator can audit a
decision at all.

evaluate_rules() is then tested with injected fake layers. The layers parameter
exists so an inpatient case can swap in BusinessRuleLayer(include_admission=True),
and it doubles as the seam that makes orchestration testable with no database:
the fakes return canned LayerResults, so what is under test is purely the fold,
the as_of handling and the citation flattening.
"""
from __future__ import annotations

import itertools
from datetime import date

from django.test import SimpleTestCase

from apps.common.enums import CitationSource, RuleLayerOutcome
from apps.rules.evaluation import (
    LayerResult,
    RuleCitation,
    RuleEvaluationResult,
    combine_outcomes,
    evaluate_rules,
)
from apps.rules.matching import RuleSkip
from apps.rules.selectors import RuleContext

PASS = RuleLayerOutcome.PASS
WARNING = RuleLayerOutcome.WARNING
FAIL = RuleLayerOutcome.FAIL

ALL_OUTCOMES = (PASS, WARNING, FAIL)


class FakeLayer:
    """
    Satisfies the RuleLayerEvaluator Protocol structurally — a `layer` attribute
    and an `evaluate` method, no base class, no database.

    That this works at all is the open-closed property under test: adding a
    register means writing a new class, never editing evaluate_rules().
    """

    def __init__(self, layer: str, result: LayerResult) -> None:
        self.layer = layer
        self._result = result
        self.calls: list[date] = []

    def evaluate(self, context: RuleContext, as_of: date) -> LayerResult:
        self.calls.append(as_of)
        return self._result


def citation(code: str, outcome: str, source: str = CitationSource.MEDEXA) -> RuleCitation:
    return RuleCitation(source=source, code=code, outcome=outcome, text=f"{code} text")


class CombineOutcomesMonoidTests(SimpleTestCase):
    """
    The three monoid laws, checked exhaustively over {Pass, Warning, Fail}.
    """

    databases = []

    def test_worst_wins_ordering(self):
        self.assertEqual(combine_outcomes([PASS, WARNING]), WARNING)
        self.assertEqual(combine_outcomes([PASS, FAIL]), FAIL)
        self.assertEqual(combine_outcomes([WARNING, FAIL]), FAIL)
        self.assertEqual(combine_outcomes([PASS, WARNING, FAIL]), FAIL)

    def test_identity_element_is_pass(self):
        """
        Empty input yields Pass, and Pass combined with anything leaves it
        unchanged. "No rule had anything to say" is genuinely a pass, not a
        special case bolted on — which is what makes the fold in evaluate_rules()
        safe to run over zero layers.
        """
        self.assertEqual(combine_outcomes([]), PASS)
        for outcome in ALL_OUTCOMES:
            with self.subTest(outcome=outcome):
                self.assertEqual(combine_outcomes([PASS, outcome]), outcome)
                self.assertEqual(combine_outcomes([outcome, PASS]), outcome)

    def test_commutativity_over_the_whole_domain(self):
        """Order-independence: the property that makes layer order irrelevant."""
        for left, right in itertools.product(ALL_OUTCOMES, repeat=2):
            with self.subTest(left=left, right=right):
                self.assertEqual(
                    combine_outcomes([left, right]), combine_outcomes([right, left])
                )

    def test_associativity_over_the_whole_domain(self):
        """
        Grouping-independence, all 27 triples. This is what lets each layer fold
        its own citations and the pipeline then fold the layer results, instead of
        needing one flat pass over everything.
        """
        for a, b, c in itertools.product(ALL_OUTCOMES, repeat=3):
            with self.subTest(triple=(a, b, c)):
                self.assertEqual(
                    combine_outcomes([combine_outcomes([a, b]), c]),
                    combine_outcomes([a, combine_outcomes([b, c])]),
                )

    def test_idempotence(self):
        for outcome in ALL_OUTCOMES:
            with self.subTest(outcome=outcome):
                self.assertEqual(combine_outcomes([outcome, outcome]), outcome)

    def test_unknown_outcome_is_treated_as_maximally_severe(self):
        """
        Fail-safe rather than fail-open. If a future enum value reaches this
        function before the severity table is updated, it must over-report
        severity — never silently downgrade an unrecognised verdict to "fine".
        A defaulting-to-Pass bug here would be invisible in every test that only
        used known values, which is why this one uses an unknown value on purpose.
        """
        self.assertEqual(combine_outcomes(["SomethingNew"]), "SomethingNew")
        self.assertEqual(combine_outcomes([PASS, "SomethingNew"]), "SomethingNew")
        self.assertEqual(
            combine_outcomes([FAIL, "SomethingNew"]),
            FAIL,
            "ties with Fail resolve to Fail, which is equally severe",
        )

    def test_accepts_any_iterable_including_a_generator(self):
        """
        evaluate_rules() passes a generator expression. If this only worked on
        lists it would silently consume-and-discard, returning the identity.
        """
        self.assertEqual(combine_outcomes(o for o in [PASS, FAIL]), FAIL)
        self.assertEqual(combine_outcomes(iter([])), PASS)


class RuleEvaluationResultTests(SimpleTestCase):
    """
    The derived properties on the result object — each one a question the API and
    the reviewer UI ask, answered in one place instead of recomputed per caller.
    """

    databases = []

    def _result(self, *layers: LayerResult) -> RuleEvaluationResult:
        return RuleEvaluationResult(
            outcome=combine_outcomes(layer.outcome for layer in layers),
            as_of=date(2026, 8, 13),
            layers=layers,
        )

    def test_citations_flatten_in_layer_order(self):
        """
        Order is stable and meaningful: a decision letter cites business rules
        before regulations, matching the pipeline order.
        """
        result = self._result(
            LayerResult("MedexaBusiness", FAIL, citations=(citation("A", FAIL),)),
            LayerResult(
                "Regulatory",
                PASS,
                citations=(
                    citation("B", PASS, CitationSource.REGULATORY),
                    citation("C", PASS, CitationSource.BRVR),
                ),
            ),
        )
        self.assertEqual([c.code for c in result.citations], ["A", "B", "C"])

    def test_skips_flatten_across_layers(self):
        result = self._result(
            LayerResult("MedexaBusiness", WARNING, skipped=(RuleSkip("A", "boom"),)),
            LayerResult("Regulatory", PASS, skipped=(RuleSkip("B", "bang"),)),
        )
        self.assertEqual({s.code for s in result.skipped}, {"A", "B"})

    def test_blocked_is_exactly_fail(self):
        """
        A Warning must not block. Warnings exist so an incomplete evaluation is
        visible without denying care over a rule-authoring typo.
        """
        self.assertTrue(self._result(LayerResult("L", FAIL)).blocked)
        self.assertFalse(self._result(LayerResult("L", WARNING)).blocked)
        self.assertFalse(self._result(LayerResult("L", PASS)).blocked)

    def test_needs_escalation_if_any_layer_escalates(self):
        self.assertTrue(
            self._result(
                LayerResult("A", PASS), LayerResult("B", WARNING, escalate=True)
            ).needs_escalation
        )
        self.assertFalse(
            self._result(LayerResult("A", PASS), LayerResult("B", WARNING)).needs_escalation
        )

    def test_empty_result_is_a_clean_pass(self):
        result = RuleEvaluationResult(outcome=combine_outcomes([]), as_of=date(2026, 8, 13))
        self.assertEqual(result.outcome, PASS)
        self.assertFalse(result.blocked)
        self.assertEqual(result.citations, ())

    def test_result_is_immutable(self):
        result = self._result(LayerResult("L", PASS))
        with self.assertRaises(Exception):
            result.outcome = FAIL


class EvaluateRulesOrchestrationTests(SimpleTestCase):
    """
    evaluate_rules() with injected fakes: the fold, as_of handling, and the
    guarantee that every layer runs.
    """

    databases = []

    def setUp(self):
        self.context = RuleContext(workflow_step="Pre-Authorization", payer="Daman")

    def test_worst_layer_outcome_becomes_the_verdict(self):
        result = evaluate_rules(
            self.context,
            layers=[
                FakeLayer("A", LayerResult("A", PASS)),
                FakeLayer("B", LayerResult("B", FAIL)),
                FakeLayer("C", LayerResult("C", WARNING)),
            ],
            as_of=date(2026, 8, 13),
        )
        self.assertEqual(result.outcome, FAIL)
        self.assertTrue(result.blocked)

    def test_layer_order_does_not_change_the_verdict(self):
        """
        The commutativity proof above, exercised end-to-end. Every permutation of
        the same layers must give the same verdict.
        """
        layers = [
            LayerResult("A", PASS),
            LayerResult("B", WARNING),
            LayerResult("C", FAIL),
        ]
        verdicts = {
            evaluate_rules(
                self.context,
                layers=[FakeLayer(r.layer, r) for r in permutation],
                as_of=date(2026, 8, 13),
            ).outcome
            for permutation in itertools.permutations(layers)
        }
        self.assertEqual(verdicts, {FAIL})

    def test_every_layer_is_evaluated_even_after_a_fail(self):
        """
        No short-circuiting here, deliberately — and this is the opposite choice
        from condition evaluation, for a concrete reason. A decision letter has to
        cite every regulation that applies, not just the ones that happened to be
        checked before the first failure. Stopping early would produce a
        defensible verdict with an indefensible citation list.
        """
        after_fail = FakeLayer("Regulatory", LayerResult("Regulatory", PASS))
        evaluate_rules(
            self.context,
            layers=[
                FakeLayer("Business", LayerResult("Business", FAIL)),
                after_fail,
            ],
            as_of=date(2026, 8, 13),
        )
        self.assertEqual(len(after_fail.calls), 1, "layer after a Fail was skipped")

    def test_as_of_is_passed_through_and_recorded(self):
        """
        The same case on two different days can legitimately give two different
        answers as rule versions take effect, so the audit record has to say which
        day's rules were used.
        """
        as_of = date(2026, 3, 1)
        layer = FakeLayer("A", LayerResult("A", PASS))

        result = evaluate_rules(self.context, layers=[layer], as_of=as_of)

        self.assertEqual(result.as_of, as_of)
        self.assertEqual(layer.calls, [as_of], "as_of must reach the layer, not just the result")

    def test_as_of_defaults_to_today_and_is_explicit_in_the_result(self):
        from django.utils import timezone

        result = evaluate_rules(
            self.context, layers=[FakeLayer("A", LayerResult("A", PASS))]
        )
        self.assertEqual(result.as_of, timezone.localdate())

    def test_no_layers_is_a_clean_pass(self):
        result = evaluate_rules(self.context, layers=[], as_of=date(2026, 8, 13))
        self.assertEqual(result.outcome, PASS)
        self.assertEqual(result.layers, ())

    def test_escalation_and_citations_propagate(self):
        result = evaluate_rules(
            self.context,
            layers=[
                FakeLayer(
                    "Business",
                    LayerResult(
                        "Business",
                        WARNING,
                        citations=(citation("A", WARNING),),
                        skipped=(RuleSkip("B", "ConditionSyntaxError: boom"),),
                        escalate=True,
                    ),
                )
            ],
            as_of=date(2026, 8, 13),
        )
        self.assertTrue(result.needs_escalation)
        self.assertEqual([c.code for c in result.citations], ["A"])
        self.assertEqual([s.code for s in result.skipped], ["B"])

    def test_a_custom_layer_needs_no_base_class(self):
        """
        Structural typing, stated directly: this class inherits from nothing and
        is accepted by the pipeline because it has the right shape.
        """

        class InpatientRegisterLayer:
            layer = "Inpatient"

            def evaluate(self, context, as_of):
                return LayerResult(
                    "Inpatient",
                    WARNING,
                    citations=(citation("ADM-1", WARNING, CitationSource.INPATIENT),),
                )

        result = evaluate_rules(
            self.context, layers=[InpatientRegisterLayer()], as_of=date(2026, 8, 13)
        )
        self.assertEqual(result.outcome, WARNING)
        self.assertEqual(result.citations[0].source, CitationSource.INPATIENT)

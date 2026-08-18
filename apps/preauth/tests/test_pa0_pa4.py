"""
PA-0…PA-4 unit tests — no database required for pure scoring / FSM / narrative.
"""

from __future__ import annotations

from datetime import date
from uuid import uuid4

from django.test import SimpleTestCase

from apps.common.enums import AuthRequirement, RuleLayerOutcome
from apps.preauth.fsm import compose_recommendation, release_state_after_step1
from apps.preauth.narrative import build_deterministic_narrative
from apps.preauth.scoring import score_assessment
from apps.preauth.types import (
    ClinicalSnapshot,
    Recommendation,
    RuleCitationView,
    RuleLayerBundle,
    Step1Result,
)


def _snap(**kwargs) -> ClinicalSnapshot:
    base = dict(
        tenant_id=uuid4(),
        order_id=uuid4(),
        patient_id=uuid4(),
        visit_id=None,
        encounter_id=None,
        facility_id="DHA-F-1",
        clinician_id="DHA-P-1",
        department="OPD",
        service_code="95806",
        service_label="Home sleep study",
        payer_code="SUKOON",
        coverage_id=None,
        emirate=None,
        diagnoses=(),
        facts={"documents": {}},
    )
    base.update(kwargs)
    return ClinicalSnapshot(**base)


def _step1(req: str, docs: tuple[str, ...] = ()) -> Step1Result:
    return Step1Result(
        requirement=req,
        policy_id=None,
        policy_ref="POL-TEST",
        required_docs=docs,
        condition=None,
        reason="test",
    )


def _rules(outcome: str = RuleLayerOutcome.PASS, escalate: bool = False) -> RuleLayerBundle:
    return RuleLayerBundle(
        overall_outcome=outcome,
        as_of=date(2026, 8, 10),
        citations=(
            RuleCitationView(
                source="MEDEXA",
                code="ENA-PA-004",
                outcome=outcome,
                text="test rule",
                layer="MedexaBusiness",
            ),
        ),
        needs_escalation=escalate,
        blocked=(outcome == RuleLayerOutcome.FAIL),
    )


class ScorerTests(SimpleTestCase):
    databases = []

    def test_high_score_case_like_clm1007(self):
        """Sukoon sleep study, complete docs, Pass → high likelihood."""
        score = score_assessment(
            snapshot=_snap(payer_code="SUKOON", service_code="95806"),
            step1=_step1(AuthRequirement.REQUIRED, docs=()),
            rules=_rules(RuleLayerOutcome.PASS),
            missing_documents=[],
            near_sla_breach=False,
        )
        self.assertGreaterEqual(score.approval_likelihood, 70)
        self.assertEqual(score.payer_approval_rate, 90)

    def test_low_score_with_fail_missing_docs_sla(self):
        score = score_assessment(
            snapshot=_snap(payer_code="ENAYA"),
            step1=_step1(AuthRequirement.REQUIRED, docs=("MRI", "Conservative therapy")),
            rules=_rules(RuleLayerOutcome.FAIL),
            missing_documents=["MRI", "Conservative therapy"],
            near_sla_breach=True,
        )
        self.assertLessEqual(score.approval_likelihood, 40)
        self.assertEqual(score.deductions["docs"], 8)
        self.assertEqual(score.deductions["sla"], 4)
        self.assertEqual(score.deductions["decision"], 20)

    def test_clamp_bounds(self):
        score = score_assessment(
            snapshot=_snap(payer_code="ENAYA"),
            step1=_step1(AuthRequirement.REQUIRED, docs=("A", "B", "C", "D")),
            rules=_rules(RuleLayerOutcome.FAIL),
            missing_documents=["A", "B", "C", "D"],
            near_sla_breach=True,
        )
        self.assertGreaterEqual(score.approval_likelihood, 5)
        self.assertLessEqual(score.approval_likelihood, 98)


class FsmTests(SimpleTestCase):
    databases = []

    def test_not_required_releases(self):
        s1 = _step1(AuthRequirement.NOT_REQUIRED)
        self.assertEqual(release_state_after_step1(s1), "Released")
        self.assertEqual(
            compose_recommendation(step1=s1, rules=_rules(), missing_documents=[]),
            Recommendation.NOT_REQUIRED,
        )

    def test_unable_to_determine_escalates(self):
        s1 = _step1(AuthRequirement.UNABLE_TO_DETERMINE)
        self.assertEqual(release_state_after_step1(s1), "Blocked")
        self.assertEqual(
            compose_recommendation(step1=s1, rules=_rules(), missing_documents=[]),
            Recommendation.ESCALATE,
        )

    def test_fail_blocks(self):
        s1 = _step1(AuthRequirement.REQUIRED)
        self.assertEqual(
            compose_recommendation(
                step1=s1, rules=_rules(RuleLayerOutcome.FAIL), missing_documents=[]
            ),
            Recommendation.BLOCKED,
        )

    def test_missing_docs(self):
        s1 = _step1(AuthRequirement.REQUIRED)
        self.assertEqual(
            compose_recommendation(
                step1=s1, rules=_rules(), missing_documents=["MRI"]
            ),
            Recommendation.MISSING_INFO,
        )


class NarrativeTests(SimpleTestCase):
    databases = []

    def test_narrative_does_not_claim_decision(self):
        n = build_deterministic_narrative(
            snapshot=_snap(),
            step1=_step1(AuthRequirement.REQUIRED),
            rules=_rules(),
            score=score_assessment(
                snapshot=_snap(),
                step1=_step1(AuthRequirement.REQUIRED),
                rules=_rules(),
                missing_documents=[],
            ),
        )
        self.assertIn("does not decide", n.text.lower())
        self.assertFalse(n.unavailable)

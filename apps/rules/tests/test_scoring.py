"""Tests for approval likelihood scoring and by_layer grouping."""

from django.test import TestCase

from apps.accounts.models import Facility, Organization
from apps.claims.models import Claim, ClaimLine, Coverage, Patient, Payer
from apps.documents.models import Document
from apps.rules.evaluation import evaluate_rules, evaluation_by_layer
from apps.rules.models import Rule
from apps.rules.scoring import MIN_HISTORY_SAMPLES, compute_approval_likelihood


class ScoringAndLayerTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Score Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="SCRPAY", name="Score Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="SC-1",
            first_name="A",
            last_name="B",
        )
        self.coverage = Coverage.objects.create(
            patient=self.patient,
            payer=self.payer,
            member_id="M1",
            status=Coverage.Status.ACTIVE,
        )
        self.claim = Claim.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            payer=self.payer,
            coverage=self.coverage,
            claim_number="CLM-SCR-1",
        )
        ClaimLine.objects.create(
            claim=self.claim,
            line_number=1,
            cpt_code="97110",
            icd_codes=["M25.512"],
        )

    def _rule(self, **kwargs):
        defaults = dict(
            organization=self.org,
            rule_code=kwargs.pop("rule_code", "R-SCR"),
            name="Score",
            rule_type=Rule.RuleType.MEDEXA,
            workflow_step=Rule.WorkflowStep.PREAUTH,
            action=Rule.Action.FLAG,
            severity=Rule.Severity.MEDIUM,
            status=Rule.Status.ACTIVE,
            is_active=True,
            condition_json={},
        )
        defaults.update(kwargs)
        return Rule.objects.create(**defaults)

    def test_by_layer_groups_medexa_and_regulatory(self):
        m = self._rule(
            rule_code="M1",
            rule_type=Rule.RuleType.MEDEXA,
            condition_json={"requires_coverage": True},
            action=Rule.Action.BLOCK,
        )
        r = self._rule(
            rule_code="REG1",
            rule_type=Rule.RuleType.REGULATORY,
            condition_json={"requires_coverage": True},
            action=Rule.Action.BLOCK,
        )
        evaluation = evaluate_rules(self.claim, [m, r])
        layers = evaluation_by_layer(evaluation)
        self.assertEqual(len(layers["MEDEXA"]), 1)
        self.assertEqual(len(layers["REGULATORY"]), 1)
        self.assertEqual(layers["MEDEXA"][0]["result"], "PASS")
        self.assertIn("by_layer", evaluation.to_dict())

    def test_likelihood_drops_when_docs_missing(self):
        rule = self._rule(
            rule_code="DOC1",
            condition_json={"required_documents": ["therapy_notes"]},
        )
        evaluation = evaluate_rules(self.claim, [rule])
        low = compute_approval_likelihood(self.claim, evaluation)
        Document.objects.create(
            organization=self.org,
            claim=self.claim,
            kind=Document.DocKind.CLINICAL_NOTE,
            title="therapy_notes",
        )
        evaluation2 = evaluate_rules(self.claim, [rule])
        high = compute_approval_likelihood(self.claim, evaluation2)
        self.assertLess(low.score, high.score)
        self.assertEqual(low.docs_component < high.docs_component, True)
        self.assertFalse(low.history_used)
        self.assertTrue(any(f.startswith("missing_document:") for f in low.top_factors))
        self.assertLessEqual(len(low.top_factors), 3)

    def test_likelihood_uses_history_when_enough_peers(self):
        # Seed peer claims: approved vs denied with same CPT
        for i, st in enumerate(
            [Claim.Status.APPROVED] * MIN_HISTORY_SAMPLES
            + [Claim.Status.DENIED] * MIN_HISTORY_SAMPLES
        ):
            c = Claim.objects.create(
                organization=self.org,
                facility=self.fac,
                patient=self.patient,
                payer=self.payer,
                coverage=self.coverage,
                claim_number=f"CLM-PEER-{i}",
                status=st,
            )
            ClaimLine.objects.create(
                claim=c, line_number=1, cpt_code="97110", icd_codes=[]
            )

        rule = self._rule(
            rule_code="OK",
            condition_json={"requires_coverage": True},
            action=Rule.Action.BLOCK,
        )
        evaluation = evaluate_rules(self.claim, [rule])
        info = compute_approval_likelihood(self.claim, evaluation)
        self.assertTrue(info.history_used)
        self.assertEqual(info.history_component, 0.5)
        self.assertGreaterEqual(info.history_sample_size, MIN_HISTORY_SAMPLES)

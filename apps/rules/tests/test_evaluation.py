"""Unit tests for stateless rule evaluation (minimal DB)."""

from django.test import TestCase

from apps.accounts.models import Facility, Organization
from apps.claims.models import Claim, ClaimLine, Coverage, Patient, Payer
from apps.documents.models import Document
from apps.rules.evaluation import SEVERITY_POINTS, evaluate_rules
from apps.rules.models import Rule


class RuleEvaluationTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Eval Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="EVALPAY", name="Eval Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="EV-1",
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
            claim_number="CLM-EVAL-1",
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
            rule_code=kwargs.pop("rule_code", "R-TEST"),
            name="Test",
            rule_type=Rule.RuleType.MEDEXA,
            workflow_step=Rule.WorkflowStep.ELIGIBILITY,
            action=Rule.Action.BLOCK,
            severity=Rule.Severity.HIGH,
            status=Rule.Status.ACTIVE,
            is_active=True,
            condition_json={},
        )
        defaults.update(kwargs)
        return Rule.objects.create(**defaults)

    def test_block_coverage_status_requirement_pass(self):
        rule = self._rule(
            rule_code="ELIG-ACTIVE",
            condition_json={"coverage_status_in": ["active"], "requires_coverage": True},
        )
        result = evaluate_rules(self.claim, [rule])
        self.assertEqual(len(result.evaluated), 1)
        self.assertTrue(result.evaluated[0].passed)
        self.assertEqual(result.total_risk_score, 0)
        self.assertFalse(result.has_block_failure)

    def test_block_coverage_status_requirement_fail(self):
        self.coverage.status = Coverage.Status.EXPIRED
        self.coverage.save()
        rule = self._rule(
            rule_code="ELIG-ACTIVE",
            condition_json={"coverage_status_in": ["active"]},
            severity=Rule.Severity.CRITICAL,
        )
        result = evaluate_rules(self.claim, [rule])
        self.assertFalse(result.evaluated[0].passed)
        self.assertTrue(result.has_block_failure)
        self.assertEqual(result.total_risk_score, SEVERITY_POINTS[Rule.Severity.CRITICAL])

    def test_flag_bad_state_expired(self):
        self.coverage.status = Coverage.Status.EXPIRED
        self.coverage.save()
        rule = self._rule(
            rule_code="ELIG-FLAG-EXP",
            action=Rule.Action.FLAG,
            severity=Rule.Severity.MEDIUM,
            condition_json={"coverage_status_in": ["expired", "suspended"]},
        )
        result = evaluate_rules(self.claim, [rule])
        self.assertFalse(result.evaluated[0].passed)
        self.assertEqual(result.total_risk_score, SEVERITY_POINTS[Rule.Severity.MEDIUM])

        self.coverage.status = Coverage.Status.ACTIVE
        self.coverage.save()
        result2 = evaluate_rules(self.claim, [rule])
        self.assertTrue(result2.evaluated[0].passed)

    def test_required_documents_missing_and_extra_ignored(self):
        Document.objects.create(
            organization=self.org,
            claim=self.claim,
            kind=Document.DocKind.OTHER,
            title="unrelated_scan",
        )
        rule = self._rule(
            rule_code="PA-DOCS",
            workflow_step=Rule.WorkflowStep.PREAUTH,
            action=Rule.Action.FLAG,
            condition_json={"required_documents": ["therapy_notes", "ultrasound_report"]},
        )
        result = evaluate_rules(self.claim, [rule])
        self.assertFalse(result.evaluated[0].passed)
        self.assertEqual(
            set(result.missing_documents),
            {"therapy_notes", "ultrasound_report"},
        )

        Document.objects.create(
            organization=self.org,
            claim=self.claim,
            kind=Document.DocKind.CLINICAL_NOTE,
            title="therapy_notes",
        )
        Document.objects.create(
            organization=self.org,
            claim=self.claim,
            kind=Document.DocKind.IMAGING,
            title="ultrasound_report.pdf",
        )
        result2 = evaluate_rules(self.claim, [rule])
        self.assertTrue(result2.evaluated[0].passed)
        self.assertEqual(result2.missing_documents, [])

    def test_rule_code_applicability_skips(self):
        rule = self._rule(
            rule_code="PA-CPT-99999",
            workflow_step=Rule.WorkflowStep.PREAUTH,
            code="99999",
            action=Rule.Action.FLAG,
            condition_json={"required_documents": ["x"]},
        )
        result = evaluate_rules(self.claim, [rule])
        self.assertEqual(result.evaluated, [])

    def test_risk_score_sums_failures(self):
        self.coverage.status = Coverage.Status.EXPIRED
        self.coverage.save()
        r1 = self._rule(
            rule_code="R1",
            severity=Rule.Severity.HIGH,
            condition_json={"coverage_status_in": ["active"]},
        )
        r2 = self._rule(
            rule_code="R2",
            action=Rule.Action.WARN,
            severity=Rule.Severity.LOW,
            condition_json={"coverage_status_in": ["expired"]},
        )
        result = evaluate_rules(self.claim, [r1, r2])
        self.assertEqual(len(result.failed), 2)
        self.assertEqual(
            result.total_risk_score,
            SEVERITY_POINTS[Rule.Severity.HIGH] + SEVERITY_POINTS[Rule.Severity.LOW],
        )

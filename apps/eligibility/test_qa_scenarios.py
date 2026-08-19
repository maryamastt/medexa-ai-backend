from __future__ import annotations

from io import StringIO

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import Facility, Tenant
from apps.common.enums import EligibilityOutcome, VisitType
from apps.common.tenancy import set_tenant_context
from apps.eligibility.models import EligibilityCheck, EligibilityReview
from apps.eligibility.visit_services import (
    VisitEligibilityError,
    VisitEligibilityService,
    _scenario_allowed,
)
from apps.encounters.models import Visit


@override_settings(
    AUTH_REQUIRED=False,
    MOCK_AUTH_TENANT_SLUG="eligibility-qa",
    MOCK_AUTH_USER_EMAIL="eligibility.qa@medexa.local",
    DEPLOYMENT_ENVIRONMENT="test",
    PAYER_PROVIDER="mock",
    ELIGIBILITY_QA_MODE=True,
    ELIGIBILITY_ENABLE_MOCK_SCENARIOS=False,
    MODEL_PROVIDER="mock",
)
class SeededEligibilityQaScenarioTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_eligibility_qa", stdout=StringIO())
        cls.tenant = Tenant.objects.get(slug="eligibility-qa")
        cls.facility = Facility.objects.get(
            tenant=cls.tenant, code="QA-FACILITY"
        )
        cls.user = cls.tenant.users.get(email__iexact="eligibility.qa@medexa.local")

    def setUp(self):
        set_tenant_context(self.tenant.id)
        self.client = APIClient()

    def test_qa_facility_seed_is_canonical_and_active(self):
        self.assertEqual(self.facility.name, "Medexa QA Facility")
        self.assertTrue(self.facility.active)

    def visit(self, index: int) -> Visit:
        return Visit.objects.select_related("coverage", "patient").get(
            tenant=self.tenant,
            patient__mrn=f"QA-{index}",
            department_key=f"qa-{index}",
        )

    def execute(self, index: int):
        visit = self.visit(index)
        return visit, VisitEligibilityService().execute(
            self.tenant.id, visit.id, self.user
        ).check

    def test_seeded_patient_1_is_eligible(self):
        visit, check = self.execute(1)

        self.assertEqual(visit.patient.get_emirates_id(), "784-1991-0000001-1")
        self.assertEqual(check.outcome, EligibilityOutcome.ELIGIBLE)
        self.assertEqual(check.readiness_score, 100)
        self.assertEqual(check.items.count(), 4)
        self.assertEqual(set(check.items.values_list("result", flat=True)), {"Pass"})

    def test_seeded_patient_2_is_not_eligible(self):
        visit, check = self.execute(2)

        self.assertEqual(visit.patient.get_emirates_id(), "784-1992-0000002-2")
        self.assertEqual(check.outcome, EligibilityOutcome.NOT_ELIGIBLE)
        self.assertTrue(check.items.filter(result="Fail").exists())
        self.assertIn("inactive", check.payer_stated_reason.lower())
        self.assertTrue(
            EligibilityReview.objects.filter(
                eligibility_check=check, status="OPEN"
            ).exists()
        )

    def test_seeded_patient_3_is_ambiguous_without_guessing(self):
        visit, check = self.execute(3)

        self.assertEqual(visit.patient.get_emirates_id(), "784-1993-0000003-3")
        self.assertEqual(check.outcome, EligibilityOutcome.AMBIGUOUS)
        self.assertEqual(check.candidates.count(), 2)
        self.assertIn("payerCandidate", check.uncertain_fields)
        self.assertTrue(
            EligibilityReview.objects.filter(
                eligibility_check=check, status="OPEN"
            ).exists()
        )

    def test_seeded_patient_4_is_pending_with_retry_metadata(self):
        visit, check = self.execute(4)

        self.assertEqual(visit.patient.get_emirates_id(), "784-1994-0000004-4")
        self.assertEqual(check.outcome, EligibilityOutcome.PENDING)
        self.assertEqual(check.retry_metadata["errorCode"], "PAYER_TIMEOUT")
        self.assertGreater(check.retry_metadata["backoffSeconds"], 0)

    def test_seeded_patient_5_requires_explicit_emergency_bypass(self):
        visit, initial = self.execute(5)

        self.assertEqual(visit.patient.get_emirates_id(), "784-1995-0000005-5")
        self.assertEqual(visit.visit_type, VisitType.EMERGENCY)
        self.assertEqual(initial.outcome, EligibilityOutcome.PENDING)
        self.assertNotEqual(visit.eligibility_state, EligibilityOutcome.BYPASSED)

        response = self.client.post(
            f"/api/v1/visits/{visit.id}/eligibility/bypass",
            {"justification": "Emergency stabilization cannot wait."},
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        visit.refresh_from_db()
        current = VisitEligibilityService().current(self.tenant.id, visit.id)
        self.assertEqual(visit.eligibility_state, EligibilityOutcome.BYPASSED)
        self.assertEqual(current.outcome, EligibilityOutcome.BYPASSED)
        self.assertIsNone(visit.eligibility_bypasses.get().reconciled_at)

    def test_seeded_patient_5_never_bypasses_without_explicit_action(self):
        visit, check = self.execute(5)

        visit.refresh_from_db()
        self.assertEqual(check.outcome, EligibilityOutcome.PENDING)
        self.assertEqual(visit.eligibility_state, EligibilityOutcome.PENDING)
        self.assertFalse(visit.eligibility_bypasses.exists())

    def test_non_emergency_bypass_is_rejected(self):
        visit = self.visit(1)

        with self.assertRaises(VisitEligibilityError) as caught:
            VisitEligibilityService().bypass(
                self.tenant.id, visit.id, "Urgent request", self.user
            )

        self.assertEqual(caught.exception.code, "EMERGENCY_ONLY")
        self.assertEqual(caught.exception.http_status, 409)

    def test_bypass_without_justification_is_rejected(self):
        visit = self.visit(5)

        with self.assertRaises(VisitEligibilityError) as caught:
            VisitEligibilityService().bypass(
                self.tenant.id, visit.id, "   ", self.user
            )

        self.assertEqual(caught.exception.code, "JUSTIFICATION_REQUIRED")
        self.assertFalse(visit.eligibility_bypasses.exists())

    @override_settings(DEPLOYMENT_ENVIRONMENT="production")
    def test_production_ignores_marker_and_explicit_override(self):
        visit = self.visit(2)

        check = VisitEligibilityService().execute(
            self.tenant.id,
            visit.id,
            self.user,
            scenario="inactive_member",
        ).check

        self.assertEqual(check.outcome, EligibilityOutcome.ELIGIBLE)

    @override_settings(PAYER_PROVIDER="edch")
    def test_non_mock_payer_ignores_qa_marker(self):
        self.assertEqual(_scenario_allowed(None, self.visit(2)), "eligible")

    @override_settings(ELIGIBILITY_QA_MODE=False)
    def test_disabled_qa_mode_ignores_marker(self):
        visit = self.visit(2)

        check = VisitEligibilityService().execute(
            self.tenant.id, visit.id, self.user
        ).check

        self.assertEqual(check.outcome, EligibilityOutcome.ELIGIBLE)

    def test_unknown_marker_falls_back_to_normal_behavior(self):
        visit = self.visit(1)
        visit.coverage.plan_name = "MEDEXA-QA-SCENARIO-SOMETHING-UNKNOWN"
        visit.coverage.save(update_fields=["plan_name", "updated_at"])

        check = VisitEligibilityService().execute(
            self.tenant.id, visit.id, self.user
        ).check

        self.assertEqual(check.outcome, EligibilityOutcome.ELIGIBLE)

    def test_repeated_seeded_visit_request_replays_one_eligibility_operation(self):
        visit = self.visit(1)
        payload = {
            "emiratesId": visit.patient.get_emirates_id(),
            "coverageId": str(visit.coverage_id),
            "department": "QA Replay Department",
            "facilityId": "QA-FACILITY",
            "serviceContextSource": "MANUAL",
            "serviceType": "99213 - Established patient outpatient visit",
            "visitType": "SCHEDULED",
        }

        first = self.client.post("/api/v1/visits", payload, format="json")
        second = self.client.post("/api/v1/visits", payload, format="json")

        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(second.status_code, 200, second.data)
        self.assertTrue(second.data["eligibilityOperation"]["idempotentReplay"])
        self.assertEqual(first.data["id"], second.data["id"])
        self.assertEqual(
            EligibilityCheck.objects.filter(visit_id=first.data["id"]).count(), 1
        )

    def test_tenant_isolation_rejects_cross_tenant_visit_access(self):
        other = Tenant.objects.create(name="Other QA Tenant", slug="other-qa")
        visit = self.visit(2)

        with self.assertRaises(VisitEligibilityError) as caught:
            VisitEligibilityService().execute(other.id, visit.id, self.user)

        self.assertEqual(caught.exception.code, "VISIT_NOT_FOUND")


class EligibilityQaSeedSafetyTests(TestCase):
    @override_settings(
        DEPLOYMENT_ENVIRONMENT="production",
        PAYER_PROVIDER="mock",
        ELIGIBILITY_QA_MODE=True,
    )
    def test_seed_command_refuses_production(self):
        with self.assertRaises(CommandError):
            call_command("seed_eligibility_qa", stdout=StringIO())

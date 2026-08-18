from datetime import date, timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.agents.models import AIInvocation, AgentRun
from apps.claims.models import Coverage, Patient, Payer
from apps.common.enums import CoverageStatus, EligibilityOutcome, Gender, VisitType
from apps.encounters.models import Visit
from apps.eligibility.models import EligibilityReview
from apps.eligibility.visit_services import VisitEligibilityService


@override_settings(
    DEPLOYMENT_ENVIRONMENT="test",
    ELIGIBILITY_QA_MODE=True,
    PAYER_PROVIDER="mock",
    MODEL_PROVIDER="mock",
)
class EligibilitySemanticIntegrationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.tenant = Tenant.objects.create(name="Eligibility Test", slug="eligibility-test")
        cls.user = AppUser.objects.create_user(
            tenant=cls.tenant, cognito_sub="eligibility-test-user",
            email="eligibility.test@medexa.local", display_name="Eligibility Reviewer",
        )
        cls.payer = Payer.objects.create(payer_code="MOCK-TEST", name="Mock Test Payer")

    def visit(self, suffix, visit_type=VisitType.SCHEDULED):
        patient = Patient(tenant=self.tenant, mrn=f"MRN-{suffix}", date_of_birth=date(1990, 1, 1), gender=Gender.MALE)
        patient.set_emirates_id(f"784-1990-{int(suffix):07d}-{suffix}")
        patient.set_full_name(f"Synthetic Patient {suffix}")
        patient.save()
        coverage = Coverage(
            tenant=self.tenant, patient=patient, payer=self.payer,
            status=CoverageStatus.ACTIVE, effective_from=date.today() - timedelta(days=30),
            effective_to=date.today() + timedelta(days=30),
        )
        coverage.set_member_id(f"MEMBER-{suffix}")
        coverage.save()
        return Visit.objects.create(
            tenant=self.tenant, patient=patient, coverage=coverage,
            facility_id="FACILITY-1", department=f"Department {suffix}", department_key=f"department-{suffix}",
            registered_on=date.today(), visit_type=visit_type, checked_in_at=timezone.now(),
            checked_in_by=self.user, requested_cpt_code="99213",
            service_description="Established patient visit", benefit_category="Evaluation and Management",
        )

    def test_four_checks_and_fhir_parity_are_deterministic(self):
        visit = self.visit("1")
        check = VisitEligibilityService().execute(self.tenant.id, visit.id, self.user, scenario="inactive_member").check
        self.assertEqual(check.outcome, EligibilityOutcome.NOT_ELIGIBLE)
        self.assertEqual(check.items.count(), 4)
        self.assertTrue(check.items.filter(failure_reason__icontains="inactive").exists())
        extension = next(item for item in check.fhir_projection["extension"] if item["url"].endswith("eligibility-outcome"))
        self.assertEqual(extension["valueString"], check.outcome)
        self.assertEqual(EligibilityReview.objects.filter(eligibility_check=check, status="OPEN").count(), 1)
        self.assertTrue(AgentRun.objects.filter(visit=visit).exists())
        self.assertTrue(AIInvocation.objects.filter(eligibility_check=check, provider="mock").exists())

    def test_pending_has_retry_backoff_and_model_cannot_change_outcome(self):
        visit = self.visit("2")
        check = VisitEligibilityService().execute(self.tenant.id, visit.id, self.user, scenario="timeout").check
        self.assertEqual(check.outcome, EligibilityOutcome.PENDING)
        self.assertGreater(check.retry_metadata["backoffSeconds"], 0)
        self.assertEqual(check.advisory_context["abstained"], True)

    def test_seeded_qa_plan_selects_scenario_without_a_client_header(self):
        visit = self.visit("6")
        visit.coverage.plan_name = "MEDEXA-QA-SCENARIO-NOT-ELIGIBLE"
        visit.coverage.save(update_fields=["plan_name", "updated_at"])

        check = VisitEligibilityService().execute(
            self.tenant.id, visit.id, self.user
        ).check

        self.assertEqual(check.outcome, EligibilityOutcome.NOT_ELIGIBLE)

    @override_settings(PAYER_PROVIDER="edch")
    @patch("apps.integrations.tasks.submit_eligibility_task.delay")
    def test_edch_provider_returns_pending_and_enqueues_the_existing_check(self, delay):
        visit = self.visit("5")
        with self.captureOnCommitCallbacks(execute=True):
            check = VisitEligibilityService().execute(
                self.tenant.id, visit.id, self.user, scenario="eligible"
            ).check

        self.assertEqual(check.outcome, EligibilityOutcome.PENDING)
        self.assertEqual(check.source, "PAYER_REALTIME")
        self.assertEqual(check.retry_metadata["errorCode"], "EDCH_PENDING")
        self.assertEqual(delay.call_count, 1)
        self.assertEqual(delay.call_args.args[2], str(check.id))
        replay = VisitEligibilityService().execute(
            self.tenant.id, visit.id, self.user
        )
        self.assertTrue(replay.idempotent_replay)
        self.assertEqual(replay.check.id, check.id)
        self.assertEqual(delay.call_count, 1)

    def test_candidate_resolution_updates_fhir_parity(self):
        visit = self.visit("3")
        service = VisitEligibilityService()
        check = service.execute(self.tenant.id, visit.id, self.user, scenario="multiple_records").check
        resolved = service.resolve(self.tenant.id, visit.id, check.candidates.first().id, self.user, "Verified payer record")
        self.assertEqual(resolved.outcome, EligibilityOutcome.ELIGIBLE)
        extension = next(item for item in resolved.fhir_projection["extension"] if item["url"].endswith("eligibility-outcome"))
        self.assertEqual(extension["valueString"], EligibilityOutcome.ELIGIBLE)

    def test_emergency_bypass_and_retrospective_reconciliation(self):
        visit = self.visit("4", VisitType.EMERGENCY)
        service = VisitEligibilityService()
        bypass = service.bypass(self.tenant.id, visit.id, "Emergency stabilization required", self.user)
        self.assertEqual(bypass.bypass_check.outcome, EligibilityOutcome.BYPASSED)
        self.assertEqual(bypass.bypass_check.items.count(), 4)
        operation = service.reconcile(self.tenant.id, visit.id, self.user, scenario="eligible")
        bypass.refresh_from_db()
        self.assertEqual(operation.check.outcome, EligibilityOutcome.ELIGIBLE)
        self.assertIsNotNone(bypass.reconciled_at)

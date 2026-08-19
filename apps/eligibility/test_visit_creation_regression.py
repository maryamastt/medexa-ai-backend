from __future__ import annotations

from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import AppUser, Facility, Tenant
from apps.agents.models import AgentRun
from apps.claims.models import Coverage, Payer
from apps.common.enums import VisitType
from apps.common.live_runner import LiveRCMPipeline
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import Visit
from apps.eligibility.models import EligibilityCheck
from apps.eligibility.visit_services import VisitEligibilityError


FULL_99213_DISPLAY = (
    "99213 - Office or other outpatient visit for the evaluation and management "
    "of an established patient, which requires at least 2 of these 3 key "
    "components: An expanded problem focused history; An expanded problem focused "
    "examination; Medical decision making of low complexity. Counseling and "
    "coordination of care with other providers or agencies are provided consistent "
    "with the nature of the problem(s) and the patient's and/or family's needs. "
    "Usually, the presenting problem(s) are of low to moderate severity. Physicians "
    "typically spend 15 minutes face-to-face with the patient and/or family."
)


@override_settings(
    AUTH_REQUIRED=False,
    MOCK_AUTH_TENANT_SLUG="visit-regression",
    MOCK_AUTH_USER_EMAIL="visit-regression@medexa.local",
    PAYER_PROVIDER="mock",
    MODEL_PROVIDER="mock",
)
class CanonicalVisitEligibilityRegressionTests(TestCase):
    patient_url = "/api/patients/"
    coverage_url = "/api/coverages/"
    visits_url = "/api/v1/visits"

    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="Visit Regression", slug="visit-regression"
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            tenant=self.tenant,
            cognito_sub="mock:visit-regression",
            email="visit-regression@medexa.local",
            display_name="Visit Regression User",
        )
        Facility.objects.create(
            tenant=self.tenant, code="2222", name="Visit Regression Facility"
        )
        self.payer = Payer.objects.create(
            payer_code="VISIT-REGRESSION-PAYER",
            name="Visit Regression Payer",
            active=True,
        )
        self.client = APIClient()

    def create_patient_and_coverage(self):
        patient = self.client.post(
            self.patient_url,
            {
                "emiratesId": "784-1111-1111111-1",
                "name": {"text": "Canonical Visit Patient"},
                "birthDate": "1990-01-15",
                "gender": "FEMALE",
            },
            format="json",
        )
        self.assertEqual(patient.status_code, 201, patient.data)
        coverage = self.client.post(
            self.coverage_url,
            {
                "patientId": patient.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "VISIT-MEMBER-99213"},
                "period": {"start": "2026-01-01", "end": "2026-12-31"},
                "planName": "Visit Regression Plan",
                "status": "active",
            },
            format="json",
        )
        self.assertEqual(coverage.status_code, 201, coverage.data)
        return patient, coverage

    def visit_payload(self, coverage_id):
        return {
            "emiratesId": "784-1111-1111111-1",
            "coverageId": coverage_id,
            "department": "Physiotherapy",
            "facilityId": "2222",
            "serviceContextSource": "MANUAL",
            "serviceType": FULL_99213_DISPLAY,
            "visitType": "WALK_IN",
        }

    def test_new_canonical_patient_and_coverage_create_visit_with_eligibility_once(self):
        _patient, coverage = self.create_patient_and_coverage()

        response = self.client.post(
            self.visits_url,
            self.visit_payload(coverage.data["rowId"]),
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["visitType"], "WALK_IN")
        self.assertEqual(response.data["requestedService"]["cptCode"], "99213")
        self.assertEqual(
            response.data["requestedService"]["serviceDescription"],
            FULL_99213_DISPLAY.removeprefix("99213 - "),
        )
        self.assertIsNotNone(response.data["eligibilityOperation"])
        self.assertEqual(response.data["eligibilityOperation"]["outcome"], "ELIGIBLE")
        visit = Visit.objects.get(pk=response.data["id"])
        self.assertEqual(visit.tenant_id, self.tenant.id)
        self.assertEqual(visit.eligibility_checks.count(), 1)
        self.assertEqual(EligibilityCheck.objects.filter(visit=visit).count(), 1)
        self.assertEqual(AgentRun.objects.filter(visit=visit).count(), 1)

        replay = self.client.post(
            self.visits_url,
            self.visit_payload(coverage.data["rowId"]),
            format="json",
        )

        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertTrue(replay.data["reused"])
        self.assertTrue(replay.data["eligibilityOperation"]["idempotentReplay"])
        self.assertEqual(Visit.objects.count(), 1)
        self.assertEqual(EligibilityCheck.objects.filter(visit=visit).count(), 1)
        self.assertEqual(AgentRun.objects.filter(visit=visit).count(), 1)

    def test_cross_tenant_coverage_is_a_structured_domain_error(self):
        self.create_patient_and_coverage()
        other_tenant = Tenant.objects.create(
            name="Other Visit Tenant", slug="other-visit-tenant"
        )
        set_tenant_context(other_tenant.id)
        AppUser.objects.create_user(
            tenant=other_tenant,
            cognito_sub="mock:other-visit-tenant",
            email="other-visit@medexa.local",
            display_name="Other Visit User",
        )
        with self.settings(
            MOCK_AUTH_TENANT_SLUG="other-visit-tenant",
            MOCK_AUTH_USER_EMAIL="other-visit@medexa.local",
        ):
            other_patient = self.client.post(
                self.patient_url,
                {
                    "emiratesId": "784-1111-1111111-1",
                    "name": {"text": "Other Tenant Patient"},
                    "birthDate": "1990-01-15",
                    "gender": "FEMALE",
                },
                format="json",
            )
            self.assertEqual(other_patient.status_code, 201, other_patient.data)
            other_coverage = self.client.post(
                self.coverage_url,
                {
                    "patientId": other_patient.data["rowId"],
                    "payer": {"code": self.payer.payer_code},
                    "member": {"value": "OTHER-TENANT-MEMBER"},
                },
                format="json",
            )
            self.assertEqual(other_coverage.status_code, 201, other_coverage.data)

        set_tenant_context(self.tenant.id)
        response = self.client.post(
            self.visits_url,
            self.visit_payload(other_coverage.data["rowId"]),
            format="json",
        )

        self.assertEqual(response.status_code, 404, response.data)
        self.assertEqual(response.data["error"]["code"], "COVERAGE_NOT_FOUND")
        self.assertEqual(
            response.data,
            {
                "error": {
                    "code": "COVERAGE_NOT_FOUND",
                    "message": "Coverage was not found for this patient.",
                }
            },
        )
        self.assertEqual(Visit.objects.count(), 0)

    def test_invalid_service_is_a_structured_domain_error(self):
        _patient, coverage = self.create_patient_and_coverage()
        payload = self.visit_payload(coverage.data["rowId"])
        payload["serviceType"] = "99999 - Unsupported service"

        response = self.client.post(self.visits_url, payload, format="json")

        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(response.data["error"]["code"], "INVALID_SERVICE_TYPE")
        self.assertEqual(Visit.objects.count(), 0)

    def test_cross_tenant_or_unknown_facility_is_rejected(self):
        _patient, coverage = self.create_patient_and_coverage()
        other_tenant = Tenant.objects.create(
            name="Other Facility Tenant", slug="other-facility-tenant"
        )
        Facility.objects.create(
            tenant=other_tenant, code="FAC-OTHER", name="Other Facility"
        )
        payload = self.visit_payload(coverage.data["rowId"])
        payload["facilityId"] = "FAC-OTHER"

        response = self.client.post(self.visits_url, payload, format="json")

        self.assertEqual(response.status_code, 404, response.data)
        self.assertEqual(response.data["error"]["code"], "FACILITY_NOT_FOUND")
        self.assertEqual(Visit.objects.count(), 0)

    @patch("apps.encounters.visit_views.VisitEligibilityService.execute")
    def test_expected_eligibility_failure_is_structured_json(self, execute):
        _patient, coverage = self.create_patient_and_coverage()
        execute.side_effect = VisitEligibilityError(
            "FHIR_VALIDATION_FAILED",
            "The canonical FHIR projection failed structural validation.",
            422,
        )

        response = self.client.post(
            self.visits_url,
            self.visit_payload(coverage.data["rowId"]),
            format="json",
        )

        self.assertEqual(response.status_code, 422, response.data)
        self.assertEqual(
            response.data,
            {
                "error": {
                    "code": "FHIR_VALIDATION_FAILED",
                    "message": (
                        "The canonical FHIR projection failed structural validation."
                    ),
                }
            },
        )
        self.assertEqual(Visit.objects.count(), 1)
        self.assertEqual(EligibilityCheck.objects.count(), 0)

    def test_live_rcm_uses_canonical_visit_eligibility_service(self):
        patient_response, _coverage_response = self.create_patient_and_coverage()
        visit = Visit.objects.create(
            tenant=self.tenant,
            patient_id=patient_response.data["rowId"],
            facility_id="2222",
            department="Physiotherapy",
            department_key="physiotherapy",
            visit_type=VisitType.WALK_IN,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        pipeline = LiveRCMPipeline(tenant_id=str(self.tenant.id))
        pipeline._fire_divergence = lambda *args, **kwargs: None

        step = pipeline._run_agent1_eligibility(
            {
                "tenant": self.tenant,
                "patient": visit.patient,
                "payer": self.payer,
                "visit": visit,
                "user": self.user,
            }
        )

        self.assertEqual(step.status, "succeeded")
        self.assertIsNone(step.error)
        visit.refresh_from_db()
        self.assertIsNotNone(visit.coverage_id)
        self.assertEqual(visit.eligibility_checks.count(), 1)
        self.assertEqual(step.data["checkId"], str(visit.eligibility_checks.get().id))

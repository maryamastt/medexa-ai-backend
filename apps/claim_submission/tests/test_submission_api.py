"""
WP-75 — `POST|GET .../submission` view-level tests.

`POST` now runs the real API Spec §5.7 p.62 pipeline (scrub -> sign ->
transmit) instead of WP-71-only assembly — see the "IMPORTANT"-turned-plain
note at the top of views.py for exactly what is and isn't spec-conformant
yet (`If-Match`/`Idempotency-Key` acceptance without full enforcement).
"""
from __future__ import annotations

from django.test import RequestFactory, TestCase
from rest_framework.test import force_authenticate

from apps.audit.models import AuditEvent
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_open_documentation_query,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.claim_submission.views import ClaimSubmissionView
from apps.common.enums import AuditAction, EligibilityOutcome
from apps.common.tenancy import set_tenant_context
from apps.eligibility.contracts import outcome_api


class SubmissionApiTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.tenant = make_tenant("submit-api-test", facility_license="DHA-F-7778889")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS903", "Submit API Test Payer")
        self.reviewer = make_reviewer(self.tenant, "submit.api.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-SUBAPI-1", emirates_id="784-1990-5555555-1", full_name="Hamdan Al Falasi"
        )

    def _case(self, case_ref: str, **kwargs):
        return make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref=case_ref,
            clinician_id=kwargs.pop("clinician_id", "DHA-P-7654321"),
            **kwargs,
        )

    def _post_submission(self, claim_id):
        request = self.factory.post(f"/api/case/{claim_id}/submission/", HTTP_IDEMPOTENCY_KEY="test-key-1")
        force_authenticate(request, user=self.reviewer)
        return ClaimSubmissionView.as_view()(request, claim_id=claim_id)

    def _get_submission(self, claim_id):
        request = self.factory.get(f"/api/case/{claim_id}/submission/")
        force_authenticate(request, user=self.reviewer)
        return ClaimSubmissionView.as_view()(request, claim_id=claim_id)

    def test_post_returns_202_with_operation_status_shape(self):
        case = self._case("CASE-SUBAPI-1")

        response = self._post_submission(case.id)

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.data["status"], "SUCCEEDED")
        self.assertIn("operationId", response.data)
        self.assertIsNone(response.data["statusUrl"])
        self.assertEqual(response.data["result"]["apiStatus"], "SUBMITTED")
        self.assertEqual(response["Location"], request_path(case.id))

    def test_post_allows_bypassed_visit(self):
        case = self._case("CASE-BYPASS")
        case.visit.eligibility_state = EligibilityOutcome.BYPASSED
        case.visit.save(update_fields=["eligibility_state", "updated_at"])

        response = self._post_submission(case.id)

        self.assertEqual(response.status_code, 202, response.data)
        self.assertEqual(response.data["status"], "SUCCEEDED")

    def test_post_fails_closed_for_every_unverified_visit_state(self):
        blocked_states = (
            EligibilityOutcome.PENDING,
            EligibilityOutcome.AMBIGUOUS,
            EligibilityOutcome.NOT_ELIGIBLE,
        )
        for index, eligibility_state in enumerate(blocked_states, start=1):
            with self.subTest(eligibility_state=eligibility_state):
                case = self._case(f"CASE-SUBAPI-ELIGIBILITY-{index}")
                case.visit.eligibility_state = eligibility_state
                case.visit.save(update_fields=["eligibility_state", "updated_at"])

                response = self._post_submission(case.id)

                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.data["error"]["code"], "ELIGIBILITY_NOT_VERIFIED")
                self.assertEqual(response.data["error"]["currentState"], outcome_api(eligibility_state))
                self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())
                self.assertTrue(
                    AuditEvent.objects.filter(
                        case=case,
                        action=AuditAction.CLAIM_SCRUB_BLOCKED,
                        detail__startswith="ELIGIBILITY_NOT_VERIFIED:",
                    ).exists()
                )

    def test_post_is_rejected_the_second_time(self):
        case = self._case("CASE-SUBAPI-2")
        self._post_submission(case.id)

        response = self._post_submission(case.id)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "INVALID_STATE_TRANSITION")

    def test_post_returns_scrub_blocked_envelope(self):
        # Default fixture clinician id fails ECL-VR-043.
        case = self._case("CASE-SUBAPI-3", clinician_id="DR-CS-1")

        response = self._post_submission(case.id)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "SCRUB_BLOCKED")
        detail = response.data["error"]["details"][0]
        self.assertEqual(detail["issue"], "ECL-VR-043")
        self.assertIn("field", detail)
        self.assertIn("value", detail)

    def test_post_blocked_by_open_documentation_query(self):
        case = self._case("CASE-SUBAPI-4")
        make_open_documentation_query(case, self.reviewer)

        response = self._post_submission(case.id)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "QUERY_OPEN")

    def test_get_reflects_submitted_state(self):
        case = self._case("CASE-SUBAPI-5")
        self._post_submission(case.id)

        response = self._get_submission(case.id)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["apiStatus"], "SUBMITTED")
        self.assertTrue(response.data["transactionReference"])
        self.assertEqual(response.data["signature"]["signerLicenceId"], "DHA-F-7778889")

    def test_anonymous_post_creates_system_reviewer_on_the_case_tenant(self):
        from django.contrib.auth import get_user_model

        case = self._case("CASE-SUBAPI-6")
        request = self.factory.post(
            f"/api/case/{case.id}/submission/", HTTP_IDEMPOTENCY_KEY="anon-key-1"
        )

        response = ClaimSubmissionView.as_view()(request, claim_id=case.id)

        self.assertEqual(response.status_code, 202)
        actor = get_user_model().objects.get(
            email="system@medexa.local", tenant=self.tenant
        )
        self.assertEqual(actor.tenant_id, self.tenant.id)
        self.assertEqual(actor.display_name, "System Reviewer")


def request_path(case_id) -> str:
    return f"/api/case/{case_id}/submission/"

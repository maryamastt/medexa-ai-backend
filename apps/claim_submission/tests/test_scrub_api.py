"""
WP-72 — `POST .../submission/scrub` view-level tests.

API Spec §5.7 p.60: "Both `POST /submission/scrub` and `POST /submission`
... refuse a case with an unresolved documentation query, returning 422
QUERY_OPEN" — this is a view-layer gate (a query can open after the
claim_submission row already exists), so it's tested at the view, not just
the service layer (see test_assembly.py for the `POST /submission` side of
the same gate, exercised through `assemble_claim_submission` directly).
"""
from __future__ import annotations

from django.test import RequestFactory, TestCase
from rest_framework.test import force_authenticate

from apps.claim_submission.services import assemble_claim_submission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_open_documentation_query,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.claim_submission.views import ClaimSubmissionScrubView
from apps.common.tenancy import set_tenant_context


class ScrubApiTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.tenant = make_tenant("scrub-api-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-SCRUB-API", "Scrub API Test Payer")
        self.reviewer = make_reviewer(self.tenant, "scrub.api.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-SCRUB-API-1", emirates_id="784-1990-3333333-1", full_name="Khalid Al Nuaimi"
        )

    def _post_scrub(self, claim_id):
        request = self.factory.post(f"/api/case/{claim_id}/submission/scrub/")
        # Simulate an authenticated reviewer session the way DRF expects for
        # a raw (non-APIRequestFactory) request — DRF's Request.user is a
        # property computed by its authenticators, so setting `.user`
        # directly on the underlying WSGIRequest has no effect.
        # `force_authenticate` is DRF's supported way to do this. The
        # anonymous fallback (`system@medexa.local` on the case tenant) is
        # covered by SubmissionApiTests.test_anonymous_post_creates_system_reviewer_on_the_case_tenant.
        force_authenticate(request, user=self.reviewer)
        return ClaimSubmissionScrubView.as_view()(request, claim_id=claim_id)

    def test_scrub_endpoint_returns_422_query_open_error_envelope(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-API-1",
            clinician_id="DHA-P-1234567",
        )
        assemble_claim_submission(case, actor=self.reviewer)
        make_open_documentation_query(case, self.reviewer)

        response = self._post_scrub(case.id)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "QUERY_OPEN")
        self.assertIn("correlationId", response.data["error"])
        self.assertTrue(any("QUERY_OPEN" in d["issue"] for d in response.data["error"]["details"]))

    def test_scrub_endpoint_runs_when_no_open_query(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-API-2",
            clinician_id="DHA-P-1234567",
        )
        assemble_claim_submission(case, actor=self.reviewer)

        response = self._post_scrub(case.id)

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["passed"])

    def test_scrub_endpoint_404_uses_error_envelope(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-API-3",
            clinician_id="DHA-P-1234567",
        )
        # No assemble_claim_submission() call — no claim_submission row yet.

        response = self._post_scrub(case.id)

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["error"]["code"], "NOT_FOUND")

"""
WP-73 — `GET .../submission/preview` view-level tests.

API Spec §5.7 p.62: "Response 200 application/xml, or application/json
with {xml, generatedAt, dispositionFlag} when Accept is JSON" — the content
negotiation itself (not just the XML body) is the thing under test here;
apps/claim_submission/tests/test_xml_builder.py covers the XML content.
"""
from __future__ import annotations

import xml.etree.ElementTree as ET

from django.test import RequestFactory, TestCase

from apps.claim_submission.services import assemble_claim_submission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_open_documentation_query,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.claim_submission.views import ClaimSubmissionPreviewView
from apps.common.tenancy import set_tenant_context


class PreviewApiTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.tenant = make_tenant("preview-api-test", facility_license="DHA-F-1112223")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-PREVIEW-API", "Preview API Test Payer")
        self.reviewer = make_reviewer(self.tenant, "preview.api.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-PREVIEW-API-1", emirates_id="784-1990-4444444-1", full_name="Salim Al Kaabi"
        )

    def _get_preview(self, claim_id, accept=None):
        headers = {"HTTP_ACCEPT": accept} if accept else {}
        request = self.factory.get(f"/api/case/{claim_id}/submission/preview/", **headers)
        return ClaimSubmissionPreviewView.as_view()(request, claim_id=claim_id)

    def test_preview_defaults_to_raw_xml(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PV-1")
        assemble_claim_submission(case, actor=self.reviewer)

        response = self._get_preview(case.id)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/xml")
        root = ET.fromstring(response.content.decode("utf-8"))
        self.assertEqual(root.tag, "Claim.Submission")

    def test_preview_returns_json_wrapper_when_accept_is_json(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PV-2")
        submission = assemble_claim_submission(case, actor=self.reviewer)

        response = self._get_preview(case.id, accept="application/json")

        self.assertEqual(response.status_code, 200)
        self.assertIn("xml", response.data)
        self.assertIn("generatedAt", response.data)
        self.assertEqual(response.data["dispositionFlag"], submission.disposition_flag)
        ET.fromstring(response.data["xml"])

    def test_preview_works_before_assembly_has_ever_run(self):
        """Preview must not require a prior POST /submission — API Spec
        §5.7 p.62 doesn't gate it on WP-71 having already created a row."""
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PV-3")

        response = self._get_preview(case.id)

        self.assertEqual(response.status_code, 200)
        root = ET.fromstring(response.content.decode("utf-8"))
        self.assertEqual(root.find("Claim").findtext("ID"), case.case_ref)

    def test_preview_blocked_by_open_documentation_query(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PV-4")
        make_open_documentation_query(case, self.reviewer)

        response = self._get_preview(case.id)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "QUERY_OPEN")

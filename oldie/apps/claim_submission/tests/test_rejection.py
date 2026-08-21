"""
WP-77 — Rejection / Failed-Upload handling (Submitted -> Rejected).

Covers `services.capture_rejection`: SOW §3.10 WP-77 p.45 ("Ingest a
DHPO/EDCH rejection or Failed-Upload report, parse its reasons into an
actionable correction list, mark the claim Rejected, and open the
correction loop"); LLD §12.H p.119 ("scrub_finding (rejection-sourced)").
There is no dedicated HTTP endpoint for this (checked API Spec §5.7's full
operation table directly), so this is a service/backend-level test only,
mirroring how a real EventBridge poll or webhook handler would call this
function.
"""
from __future__ import annotations

from apps.audit.models import AuditEvent
from apps.claim_submission.exceptions import ClaimAssemblyBlocked
from apps.claim_submission.models import ScrubFinding
from apps.claim_submission.serializers import ClaimSubmissionSerializer, serialize_scrub_result
from apps.claim_submission.services import capture_rejection, submit_claim_submission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.common.enums import AuditAction, ClaimSubmissionStatus
from apps.common.tenancy import set_tenant_context
from django.test import TestCase


class CaptureRejectionTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("reject-test", facility_license="DHA-F-3334445")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS904", "Rejection Test Payer")
        self.reviewer = make_reviewer(self.tenant, "reject.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-REJ-1", emirates_id="784-1990-6666666-1", full_name="Fatima Al Naqbi"
        )

    def _submitted_case(self, case_ref: str, **kwargs):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref=case_ref,
            clinician_id="DHA-P-1234567",
            **kwargs,
        )
        submit_claim_submission(case, actor=self.reviewer)
        return case

    def test_rejects_a_submitted_claim(self):
        case = self._submitted_case("CASE-REJ-1")

        submission = capture_rejection(case, actor=self.reviewer)

        self.assertEqual(submission.status, ClaimSubmissionStatus.REJECTED)
        self.assertIsNotNone(submission.acknowledged_at)

    def test_creates_rejection_sourced_scrub_findings(self):
        case = self._submitted_case("CASE-REJ-2")

        submission = capture_rejection(case, actor=self.reviewer)

        findings = list(ScrubFinding.objects.filter(claim_submission=submission))
        self.assertEqual(len(findings), 1)
        finding = findings[0]
        self.assertEqual(finding.brvr_rule_id, "ECL-VR-014")
        self.assertEqual(finding.object, "Claim")
        self.assertEqual(finding.element, "Gross")
        self.assertTrue(finding.fix)

    def test_transition_is_audited(self):
        case = self._submitted_case("CASE-REJ-3")

        capture_rejection(case, actor=self.reviewer)

        self.assertTrue(AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_REJECTED).exists())

    def test_second_call_is_idempotent_not_an_error(self):
        case = self._submitted_case("CASE-REJ-4")
        first = capture_rejection(case, actor=self.reviewer)

        second = capture_rejection(case, actor=self.reviewer)

        self.assertEqual(first.id, second.id)
        self.assertEqual(
            ScrubFinding.objects.filter(claim_submission=first).count(), 1, "must not duplicate findings on replay"
        )
        self.assertEqual(AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_REJECTED).count(), 1)

    def test_cannot_reject_a_claim_still_scrubbing(self):
        from apps.claim_submission.services import assemble_claim_submission

        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-REJ-5",
            clinician_id="DHA-P-1234567",
        )
        assemble_claim_submission(case, actor=self.reviewer)

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            capture_rejection(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_cannot_reject_a_case_with_no_submission_at_all(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-REJ-6",
            clinician_id="DHA-P-1234567",
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            capture_rejection(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_serializer_exposes_rejection_report(self):
        case = self._submitted_case("CASE-REJ-7")
        submission = capture_rejection(case, actor=self.reviewer)

        data = ClaimSubmissionSerializer(submission).data

        self.assertEqual(data["apiStatus"], "REJECTED")
        rejection = data["rejection"]
        self.assertIsNotNone(rejection)
        self.assertEqual(rejection["kind"], "FAILED_UPLOAD")
        self.assertIsNotNone(rejection["rejectedAt"])
        self.assertEqual(len(rejection["findings"]), 1)
        self.assertEqual(rejection["findings"][0]["ruleId"], "ECL-VR-014")
        self.assertEqual(rejection["findings"][0]["severity"], "BLOCKER")

    def test_rejection_is_none_when_not_rejected(self):
        from apps.claim_submission.models import ClaimSubmission

        case = self._submitted_case("CASE-REJ-8")
        submission = ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()

        data = ClaimSubmissionSerializer(submission).data

        self.assertIsNone(data["rejection"])

    def test_rejection_sourced_findings_are_excluded_from_scrub_result(self):
        """A rejection-sourced finding must not resurface as a WP-72
        pre-submission scrub blocker in `GET .../submission/scrub` — see
        `serializers._pre_submission_findings`."""
        case = self._submitted_case("CASE-REJ-9")
        submission = capture_rejection(case, actor=self.reviewer)

        scrub_result = serialize_scrub_result(submission)

        self.assertEqual(scrub_result["blockers"], [])
        self.assertTrue(scrub_result["passed"])

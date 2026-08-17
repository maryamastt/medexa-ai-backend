"""
WP-76 — Acknowledgement capture (Submitted -> Acknowledged).

Covers `services.capture_acknowledgement`: LLD §12.H p.118 "capture the
upload response and any subsequent acknowledgement; on accept, advance to
SUBMITTED_ACKNOWLEDGED"; SOW §3.10 WP-76 p.44-45 preconditions/acceptance
criteria ("A claim is in Submitted state (WP-75)... reliably reaches status
Acknowledged with its acknowledgement reference stored; no acknowledged
claim remains stuck in Submitted; the transition is audited"). There is no
dedicated HTTP endpoint for this (API Spec §5.7 defines none — checked
directly), so this is a service/backend-level test only, mirroring how a
real EventBridge poll or webhook handler would call this function.
"""
from __future__ import annotations

from apps.audit.models import AuditEvent
from apps.claim_submission.exceptions import ClaimAssemblyBlocked
from apps.claim_submission.services import capture_acknowledgement, submit_claim_submission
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


class CaptureAcknowledgementTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("ack-test", facility_license="DHA-F-2223334")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS903", "Ack Test Payer")
        self.reviewer = make_reviewer(self.tenant, "ack.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-ACK-1", emirates_id="784-1990-5555555-1", full_name="Salem Al Kaabi"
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

    def test_acknowledges_a_submitted_claim(self):
        case = self._submitted_case("CASE-ACK-1")

        submission = capture_acknowledgement(case, actor=self.reviewer)

        self.assertEqual(submission.status, ClaimSubmissionStatus.ACKNOWLEDGED)
        self.assertIsNotNone(submission.acknowledged_at)

    def test_transition_is_audited(self):
        case = self._submitted_case("CASE-ACK-2")

        capture_acknowledgement(case, actor=self.reviewer)

        self.assertTrue(AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_ACKNOWLEDGED).exists())

    def test_second_call_is_idempotent_not_an_error(self):
        """LLD §8.1 p.92: "idempotent & auditable." A repeat capture (e.g. a
        reconciliation sweep re-processing the same event) returns the
        already-acknowledged submission unchanged rather than erroring or
        double-auditing."""
        case = self._submitted_case("CASE-ACK-3")
        first = capture_acknowledgement(case, actor=self.reviewer)

        second = capture_acknowledgement(case, actor=self.reviewer)

        self.assertEqual(first.id, second.id)
        self.assertEqual(first.acknowledged_at, second.acknowledged_at)
        self.assertEqual(
            AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_ACKNOWLEDGED).count(), 1
        )

    def test_cannot_acknowledge_a_claim_still_scrubbing(self):
        from apps.claim_submission.services import assemble_claim_submission

        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-ACK-4",
            clinician_id="DHA-P-1234567",
        )
        assemble_claim_submission(case, actor=self.reviewer)

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            capture_acknowledgement(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_cannot_acknowledge_a_case_with_no_submission_at_all(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-ACK-5",
            clinician_id="DHA-P-1234567",
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            capture_acknowledgement(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_serializer_exposes_acknowledged_at_camel_case(self):
        from apps.claim_submission.serializers import ClaimSubmissionSerializer

        case = self._submitted_case("CASE-ACK-6")
        submission = capture_acknowledgement(case, actor=self.reviewer)

        data = ClaimSubmissionSerializer(submission).data

        self.assertIsNotNone(data["acknowledgedAt"])
        self.assertEqual(data["apiStatus"], "SUBMITTED_ACKNOWLEDGED")

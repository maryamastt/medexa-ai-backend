"""
End-to-end Claim Submission workflow connections (Group H scope).

Proves runtime handoffs documented in CLAIM-SUBMISSION-END-TO-END-AUDIT.md:
  PreAuth resume → assembly → submit → ack → AwaitRemittance → ERA → Reconciliation
  reject → resubmit → ack → Reconciliation
  idempotent ack/submit
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase, override_settings

from apps.audit.models import AuditEvent
from apps.claim_submission.events import (
    EVENT_CLAIM_ACKNOWLEDGED,
    EVENT_CLAIM_SUBMISSION_READY,
    EVENT_CLAIM_REJECTION_ESCALATED,
    recent_events,
)
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.preauth_handoff import resume_after_preauth_review
from apps.claim_submission.reconciliation_handoff import ingest_era_and_reconcile
from apps.claim_submission.services import (
    capture_acknowledgement,
    capture_rejection,
    resubmit_claim_submission,
    submit_claim_submission,
)
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.common.enums import (
    AuditAction,
    BillingStatus,
    CaseStatus,
    ClaimSubmissionStatus,
    ResubmissionType,
    ReviewStatus,
    SubmissionStatus,
)
from apps.common.tenancy import set_tenant_context


class ClaimSubmissionE2EWorkflowTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("e2e-cs", facility_license="DHA-F-7778889")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS-E2E", "E2E Payer")
        self.reviewer = make_reviewer(self.tenant, "e2e.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-E2E-1", emirates_id="784-1990-8888888-1", full_name="E2E Patient"
        )

    def _pending_preauth_case(self, case_ref: str):
        return make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref=case_ref,
            status=CaseStatus.PENDING,
            clinician_id="DHA-P-7654321",
        )

    def test_preauth_handoff_materialises_submission(self):
        case = self._pending_preauth_case("CASE-E2E-PREAUTH")

        resume_after_preauth_review(case, actor=self.reviewer)
        case.refresh_from_db()

        self.assertEqual(case.review_status, ReviewStatus.ACCEPTED)
        self.assertEqual(case.submission_status, SubmissionStatus.READY)
        self.assertEqual(case.status, CaseStatus.APPROVED)
        self.assertEqual(case.billing_status, BillingStatus.CLAIM_READY)
        self.assertTrue(ClaimSubmission.objects.filter(case=case).exists())
        self.assertTrue(any(e["type"] == EVENT_CLAIM_SUBMISSION_READY for e in recent_events()))

    def test_submit_ack_moves_case_to_await_remittance(self):
        case = self._pending_preauth_case("CASE-E2E-ACK")
        resume_after_preauth_review(case, actor=self.reviewer)

        submit_claim_submission(case, actor=self.reviewer)
        case.refresh_from_db()
        self.assertEqual(case.submission_status, SubmissionStatus.SUBMITTED)

        capture_acknowledgement(case, actor=self.reviewer)
        case.refresh_from_db()
        self.assertEqual(case.submission_status, SubmissionStatus.ACKNOWLEDGED)
        self.assertTrue(any(e["type"] == EVENT_CLAIM_ACKNOWLEDGED for e in recent_events()))

        submission = ClaimSubmission.objects.get(case=case)
        self.assertEqual(submission.status, ClaimSubmissionStatus.ACKNOWLEDGED)

    def test_ack_plus_era_runs_reconciliation(self):
        case = self._pending_preauth_case("CASE-E2E-RECON")
        resume_after_preauth_review(case, actor=self.reviewer)
        submit_claim_submission(case, actor=self.reviewer)
        capture_acknowledgement(case, actor=self.reviewer)
        case.refresh_from_db()

        line = case.service_lines.get()
        submission = ClaimSubmission.objects.get(case=case)
        payload = {
            "claim_ref": submission.claim_id,
            "payment_reference": f"ERA-{submission.claim_id}",
            "lines": [
                {
                    "activity_id": line.activity_id,
                    "net_aed": str(line.net_aed),
                    "payment_amount_aed": str(line.net_aed),
                }
            ],
        }
        _remittance, result = ingest_era_and_reconcile(case, payload, tenant=self.tenant, actor=self.reviewer)
        self.assertEqual(result["status"], "Matched")

    def test_reject_resubmit_ack_reconciliation(self):
        case = self._pending_preauth_case("E2E-R1")
        resume_after_preauth_review(case, actor=self.reviewer)
        submit_claim_submission(case, actor=self.reviewer)
        capture_rejection(case, actor=self.reviewer)
        case.refresh_from_db()
        self.assertEqual(case.submission_status, SubmissionStatus.REJECTED)

        resubmit_claim_submission(
            case,
            resubmission_type=ResubmissionType.CORRECTION,
            comment="Fixed gross calculation per DHPO rejection.",
            actor=self.reviewer,
        )
        case.refresh_from_db()
        self.assertEqual(case.submission_status, SubmissionStatus.SUBMITTED)

        capture_acknowledgement(case, actor=self.reviewer)
        case.refresh_from_db()
        self.assertEqual(case.submission_status, SubmissionStatus.ACKNOWLEDGED)

        line = case.service_lines.get()
        submission = ClaimSubmission.objects.get(case=case)
        payload = {
            "claim_ref": submission.claim_id,
            "payment_reference": f"ERA-RESUB-{submission.claim_id}",
            "lines": [
                {
                    "activity_id": line.activity_id,
                    "net_aed": str(line.net_aed),
                    "payment_amount_aed": str(line.net_aed),
                }
            ],
        }
        _remittance, result = ingest_era_and_reconcile(case, payload, tenant=self.tenant)
        self.assertEqual(result["status"], "Matched")

    def test_duplicate_ack_and_submit_are_idempotent(self):
        case = self._pending_preauth_case("CASE-E2E-IDEM")
        resume_after_preauth_review(case, actor=self.reviewer)
        submit_claim_submission(case, actor=self.reviewer)
        capture_acknowledgement(case, actor=self.reviewer)

        ack_events_before = AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_ACKNOWLEDGED).count()
        capture_acknowledgement(case, actor=self.reviewer)
        ack_events_after = AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_ACKNOWLEDGED).count()
        self.assertEqual(ack_events_before, ack_events_after)

        from apps.claim_submission.exceptions import ClaimAssemblyBlocked

        with self.assertRaises(ClaimAssemblyBlocked):
            submit_claim_submission(case, actor=self.reviewer)

    @override_settings(CLAIM_SUBMISSION_REJECTION_ESCALATION_THRESHOLD=2)
    def test_repeated_technical_rejection_escalates_reviewer(self):
        case = self._pending_preauth_case("CASE-E2E-ESC")
        resume_after_preauth_review(case, actor=self.reviewer)

        submit_claim_submission(case, actor=self.reviewer)
        capture_rejection(case, actor=self.reviewer)

        resubmit_claim_submission(
            case,
            resubmission_type=ResubmissionType.CORRECTION,
            comment="First correction attempt.",
            actor=self.reviewer,
        )
        capture_rejection(case, actor=self.reviewer)

        case.refresh_from_db()
        self.assertEqual(case.review_status, ReviewStatus.ESCALATED)
        self.assertTrue(any(e["type"] == EVENT_CLAIM_REJECTION_ESCALATED for e in recent_events()))

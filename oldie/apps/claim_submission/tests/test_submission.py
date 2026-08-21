"""
WP-75 — `services.submit_claim_submission` tests.

Covers the full API Spec §5.7 p.62 `POST /submission` pipeline: assemble
(WP-71, idempotent) -> scrub (WP-72) -> render + sign (WP-73/74) -> envelope
+ persist `eclaim_payload` -> mock-transmit (WP-75) -> advance
`claim_submission.status` to `Submitted`. See test_assembly.py / test_scrub.py
/ test_xml_builder.py / test_signing.py for each individual stage's own
tests — this file is specifically about the WP-75 orchestration and its new
`INVALID_STATE_TRANSITION` / `SCRUB_BLOCKED` gates.
"""
from __future__ import annotations

from django.test import TestCase

from apps.audit.models import AuditEvent
from apps.claim_submission.exceptions import ClaimAssemblyBlocked, ClaimScrubBlocked
from apps.claim_submission.models import EclaimPayload
from apps.claim_submission.services import submit_claim_submission
from apps.claim_submission.signing import MOCK_SIGNING_ALGORITHM
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.common.enums import AuditAction, ClaimSubmissionStatus
from apps.common.tenancy import set_tenant_context


class SubmitClaimSubmissionTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("submit-test", facility_license="DHA-F-5551234")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS902", "Submit Test Payer")
        self.reviewer = make_reviewer(self.tenant, "submit.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-SUB-1", emirates_id="784-1990-4444444-1", full_name="Layla Al Zaabi"
        )

    def _clean_case(self, case_ref: str, **kwargs):
        """A case that passes all three implemented BRVR checks (ECL-VR-017/
        014/043) — clinician id in DHA license format is the one fixture
        default (`DR-CS-1`) that would otherwise fail ECL-VR-043."""
        return make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref=case_ref,
            clinician_id="DHA-P-1234567",
            **kwargs,
        )

    def test_submits_a_clean_case_end_to_end(self):
        case = self._clean_case("CASE-SUB-1")

        submission = submit_claim_submission(case, actor=self.reviewer)

        self.assertEqual(submission.status, ClaimSubmissionStatus.SUBMITTED)
        self.assertIsNotNone(submission.submitted_at)

        payload = EclaimPayload.objects.get(claim_submission=submission)
        self.assertEqual(payload.sender_id, "DHA-F-5551234")
        self.assertEqual(payload.receiver_id, "INS902")  # no TPA -> falls back to payer code
        self.assertEqual(payload.payer_id, "INS902")
        self.assertTrue(payload.xml_s3_key)
        self.assertTrue(payload.signature_ref.startswith("mock-sig:"))

    def test_signing_produces_its_own_audit_event(self):
        """SOW §3.10 p.44 WP-74 acceptance criteria: "each signing event
        produces an AuditEvent" — distinct from the WP-71/72/75 events."""
        case = self._clean_case("CASE-SUB-7")

        submit_claim_submission(case, actor=self.reviewer)

        self.assertTrue(AuditEvent.objects.filter(case=case, action=AuditAction.CLAIM_SIGNED).exists())

    def test_works_without_a_prior_assemble_call(self):
        """POST /submission has no separate "assemble first" step in the
        real spec — submit_claim_submission must assemble on demand."""
        case = self._clean_case("CASE-SUB-2")

        submission = submit_claim_submission(case, actor=self.reviewer)

        self.assertEqual(submission.case_id, case.id)
        self.assertEqual(submission.status, ClaimSubmissionStatus.SUBMITTED)

    def test_scrub_blocker_halts_submission(self):
        # Default fixture clinician_id ("DR-CS-1") fails ECL-VR-043's
        # DHA-P-####### format check.
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-SUB-3"
        )

        with self.assertRaises(ClaimScrubBlocked) as ctx:
            submit_claim_submission(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "SCRUB_BLOCKED")
        self.assertFalse(ctx.exception.scrub_result["passed"])
        self.assertTrue(any(b["ruleId"] == "ECL-VR-043" for b in ctx.exception.scrub_result["blockers"]))
        self.assertFalse(EclaimPayload.objects.exists())

    def test_second_submission_is_rejected_not_duplicated(self):
        case = self._clean_case("CASE-SUB-4")
        submit_claim_submission(case, actor=self.reviewer)

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            submit_claim_submission(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")
        # Still exactly one transmitted payload — the retry never re-transmits.
        self.assertEqual(EclaimPayload.objects.filter(claim_submission__case=case).count(), 1)

    def test_case_not_approved_is_rejected(self):
        from apps.common.enums import CaseStatus

        case = self._clean_case("CASE-SUB-5", status=CaseStatus.PENDING)

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            submit_claim_submission(case, actor=self.reviewer)

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_serializer_exposes_transaction_reference_and_signature(self):
        from apps.claim_submission.serializers import ClaimSubmissionSerializer

        case = self._clean_case("CASE-SUB-6")
        submission = submit_claim_submission(case, actor=self.reviewer)

        data = ClaimSubmissionSerializer(submission).data

        self.assertTrue(data["transactionReference"])
        self.assertEqual(data["signature"]["signerLicenceId"], "DHA-F-5551234")
        self.assertEqual(data["signature"]["algorithm"], MOCK_SIGNING_ALGORITHM)
        self.assertEqual(data["apiStatus"], "SUBMITTED")

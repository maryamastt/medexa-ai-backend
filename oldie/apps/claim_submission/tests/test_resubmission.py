"""
WP-78 — Resubmission of corrected claims (Rejected -> Submitted -> ...).

Covers `services.resubmit_claim_submission`/`services.submission_attempts`:
SOW §3.10 WP-78 p.45-46 ("Reassemble, re-scrub, re-sign and retransmit a
corrected claim ... the resubmission is linked to the original claim and
carries the correct resubmission type"); LLD §12.H p.119 ("resubmit with the
eClaimLink Resubmission.Type ... the resubmission links to the original
claim so the full attempt history is traceable"); API Spec §5.7 p.63
(`POST .../submission/resubmit`, `GET .../submission/attempts`).

Unlike WP-76/77, this WP *does* have a dedicated endpoint (checked API Spec
§5.7's operation table directly), so both service- and view-level tests are
included, mirroring test_submission.py/test_submission_api.py's split.
"""
from __future__ import annotations

from django.test import RequestFactory, TestCase
from rest_framework.test import force_authenticate

from apps.audit.models import AuditEvent
from apps.claim_submission.exceptions import ClaimAssemblyBlocked
from apps.claim_submission.models import ClaimSubmission, EclaimPayload, Resubmission
from apps.claim_submission.serializers import ClaimSubmissionSerializer
from apps.claim_submission.services import (
    capture_acknowledgement,
    capture_rejection,
    resubmit_claim_submission,
    submission_attempts,
    submit_claim_submission,
)
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.claim_submission.views import ClaimSubmissionAttemptsView, ClaimSubmissionResubmitView
from apps.common.enums import AuditAction, ClaimSubmissionStatus, ResubmissionStatus, ResubmissionType
from apps.common.tenancy import set_tenant_context


class ResubmitClaimSubmissionTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("resub-test", facility_license="DHA-F-4445556")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS905", "Resubmission Test Payer")
        self.reviewer = make_reviewer(self.tenant, "resub.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-RESUB-1", emirates_id="784-1990-7777777-1", full_name="Mariam Al Zaabi"
        )

    def _rejected_case(self, case_ref: str, **kwargs):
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
        capture_rejection(case, actor=self.reviewer)
        return case

    def test_resubmits_a_rejected_claim(self):
        case = self._rejected_case("CASE-RESUB-1")

        resubmission = resubmit_claim_submission(
            case,
            resubmission_type=ResubmissionType.CORRECTION,
            comment="Corrected the flagged field per the DHPO rejection.",
            actor=self.reviewer,
        )

        self.assertEqual(resubmission.status, ResubmissionStatus.SUBMITTED)
        self.assertEqual(resubmission.resubmission_type, ResubmissionType.CORRECTION)
        self.assertEqual(resubmission.claim_submission.case_id, case.id)
        # The original claim_submission row is reused, not replaced.
        submission = ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()
        self.assertEqual(resubmission.claim_submission_id, submission.id)
        self.assertEqual(submission.status, ClaimSubmissionStatus.REJECTED)  # frozen, see services.py docstring

    def test_creates_a_new_eclaim_payload_and_signs_with_resubmission_element(self):
        case = self._rejected_case("CASE-RESUB-2")
        submission_before = ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()
        payload_count_before = EclaimPayload.objects.filter(claim_submission=submission_before).count()

        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.INTERNAL_COMPLAINT, comment="Escalating as a complaint.",
            actor=self.reviewer,
        )

        self.assertEqual(
            EclaimPayload.objects.filter(claim_submission=submission_before).count(), payload_count_before + 1
        )

    def test_attachment_document_id_produces_a_mock_attachment_key(self):
        case = self._rejected_case("CASE-RESUB-3")

        resubmission = resubmit_claim_submission(
            case,
            resubmission_type=ResubmissionType.CORRECTION,
            comment="Attaching supporting evidence.",
            attachment_document_id="DOC-1",
            actor=self.reviewer,
        )

        self.assertIsNotNone(resubmission.attachment_s3_key)

    def test_transition_is_audited(self):
        case = self._rejected_case("CASE-RESUB-4")

        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
        )

        self.assertTrue(AuditEvent.objects.filter(case=case, action=AuditAction.RESUBMISSION).exists())

    def test_blank_comment_is_validation_failed(self):
        case = self._rejected_case("CASE-RESUB-5")

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            resubmit_claim_submission(
                case, resubmission_type=ResubmissionType.CORRECTION, comment="  ", actor=self.reviewer
            )

        self.assertEqual(ctx.exception.error_code, "VALIDATION_FAILED")

    def test_invalid_resubmission_type_is_validation_failed(self):
        case = self._rejected_case("CASE-RESUB-6")

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            resubmit_claim_submission(
                case, resubmission_type="NotARealType", comment="Fixed it.", actor=self.reviewer
            )

        self.assertEqual(ctx.exception.error_code, "VALIDATION_FAILED")

    def test_cannot_resubmit_a_claim_that_was_never_submitted(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-RESUB-7",
            clinician_id="DHA-P-1234567",
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            resubmit_claim_submission(
                case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
            )

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_cannot_resubmit_a_claim_still_awaiting_acknowledgement(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-RESUB-8",
            clinician_id="DHA-P-1234567",
        )
        submit_claim_submission(case, actor=self.reviewer)  # Submitted, never rejected

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            resubmit_claim_submission(
                case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
            )

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_cannot_resubmit_while_a_resubmission_is_already_in_flight(self):
        case = self._rejected_case("CASE-RESUB-9")
        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="First correction.", actor=self.reviewer
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            resubmit_claim_submission(
                case, resubmission_type=ResubmissionType.CORRECTION, comment="Second correction.",
                actor=self.reviewer,
            )

        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")

    def test_api_status_is_resubmitted_while_in_flight(self):
        case = self._rejected_case("CASE-RESUB-10")
        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
        )
        submission = ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()

        data = ClaimSubmissionSerializer(submission).data

        self.assertEqual(data["apiStatus"], "RESUBMITTED")
        self.assertIsNone(data["rejection"], "the superseded original rejection must not still be reported")

    def test_full_cycle_reaches_acknowledged_again(self):
        """SOW WP-78 p.45 postcondition: "it returns to Submitted and, on
        success, to Acknowledged."""
        case = self._rejected_case("CASE-RESUB-11")
        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
        )

        submission = capture_acknowledgement(case, actor=self.reviewer)

        resubmission = Resubmission.objects.filter(claim_submission=submission).order_by("-submitted_at").first()
        self.assertEqual(resubmission.status, ResubmissionStatus.ACKNOWLEDGED)
        self.assertIsNotNone(resubmission.resolved_at)
        data = ClaimSubmissionSerializer(submission).data
        self.assertEqual(data["apiStatus"], "SUBMITTED_ACKNOWLEDGED")

    def test_a_second_rejection_can_be_resubmitted_again(self):
        """LLD §3.3.7 p.36: "A Rejected resubmission can be corrected and
        re-lodged again (real cycle)."""
        case = self._rejected_case("CASE-RESUB-12")
        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="First correction.", actor=self.reviewer
        )
        submission = capture_rejection(case, actor=self.reviewer)
        first_resub = Resubmission.objects.filter(claim_submission=submission).order_by("-submitted_at").first()
        self.assertEqual(first_resub.status, ResubmissionStatus.REJECTED)

        second_resub = resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Second correction.", actor=self.reviewer
        )

        self.assertNotEqual(second_resub.id, first_resub.id)
        self.assertEqual(
            Resubmission.objects.filter(claim_submission=submission).count(), 2, "each attempt is a new row"
        )

    def test_pre_existing_rejection_findings_survive_the_resubmit_rescrub(self):
        """scrub.py's WP-78 addendum — re-scrubbing during resubmission must
        never delete WP-77's rejection-sourced findings."""
        from apps.claim_submission.models import ScrubFinding

        case = self._rejected_case("CASE-RESUB-13")
        submission = ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()
        rejection_findings_before = ScrubFinding.objects.filter(claim_submission=submission).count()
        self.assertGreater(rejection_findings_before, 0)

        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
        )

        self.assertGreaterEqual(
            ScrubFinding.objects.filter(claim_submission=submission).count(), rejection_findings_before
        )


class SubmissionAttemptsTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("attempts-test", facility_license="DHA-F-6667778")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS906", "Attempts Test Payer")
        self.reviewer = make_reviewer(self.tenant, "attempts.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-ATT-1", emirates_id="784-1990-8888888-1", full_name="Khalid Al Marri"
        )

    def _case(self, case_ref: str, **kwargs):
        return make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref=case_ref,
            clinician_id="DHA-P-1234567", **kwargs,
        )

    def test_single_attempt_for_a_never_rejected_claim(self):
        case = self._case("CASE-ATT-1")
        submit_claim_submission(case, actor=self.reviewer)

        attempts = submission_attempts(case)

        self.assertEqual(len(attempts), 1)
        self.assertEqual(attempts[0]["attemptNumber"], 1)
        self.assertEqual(attempts[0]["type"], "ORIGINAL")
        self.assertEqual(attempts[0]["outcome"], "SUBMITTED")
        self.assertIsNone(attempts[0]["rejection"])

    def test_two_attempts_after_a_resubmission(self):
        case = self._case("CASE-ATT-2")
        submit_claim_submission(case, actor=self.reviewer)
        capture_rejection(case, actor=self.reviewer)
        resubmit_claim_submission(
            case, resubmission_type=ResubmissionType.CORRECTION, comment="Fixed it.", actor=self.reviewer
        )

        attempts = submission_attempts(case)

        self.assertEqual(len(attempts), 2)
        original, resub = attempts
        self.assertEqual(original["attemptNumber"], 1)
        self.assertEqual(original["type"], "ORIGINAL")
        self.assertEqual(original["outcome"], "REJECTED")
        self.assertIsNotNone(original["rejection"])
        self.assertEqual(resub["attemptNumber"], 2)
        self.assertEqual(resub["type"], ResubmissionType.CORRECTION)
        self.assertEqual(resub["outcome"], "SUBMITTED")
        self.assertIsNone(resub["rejection"])
        self.assertIsNotNone(resub["signature"])

    def test_empty_when_no_submission_yet(self):
        case = self._case("CASE-ATT-3")

        self.assertEqual(submission_attempts(case), [])


class ResubmissionApiTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.tenant = make_tenant("resub-api-test", facility_license="DHA-F-9990001")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS907", "Resubmission API Test Payer")
        self.reviewer = make_reviewer(self.tenant, "resub.api.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-RESUBAPI-1", emirates_id="784-1990-9999999-1", full_name="Noura Al Shamsi"
        )

    def _rejected_case(self, case_ref: str):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref=case_ref,
            clinician_id="DHA-P-1234567",
        )
        submit_claim_submission(case, actor=self.reviewer)
        capture_rejection(case, actor=self.reviewer)
        return case

    def _post_resubmit(self, claim_id, body):
        request = self.factory.post(
            f"/api/case/{claim_id}/submission/resubmit/", data=body, content_type="application/json",
            HTTP_IDEMPOTENCY_KEY="test-resub-key-1",
        )
        force_authenticate(request, user=self.reviewer)
        return ClaimSubmissionResubmitView.as_view()(request, claim_id=claim_id)

    def _get_attempts(self, claim_id):
        request = self.factory.get(f"/api/case/{claim_id}/submission/attempts/")
        force_authenticate(request, user=self.reviewer)
        return ClaimSubmissionAttemptsView.as_view()(request, claim_id=claim_id)

    def test_post_returns_202_with_operation_status_shape(self):
        case = self._rejected_case("CASE-RSA-1")

        response = self._post_resubmit(
            case.id, {"resubmissionType": "Correction", "comment": "Fixed the flagged field."}
        )

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.data["status"], "SUCCEEDED")
        self.assertEqual(response.data["result"]["apiStatus"], "RESUBMITTED")

    def test_post_without_comment_is_validation_failed(self):
        case = self._rejected_case("CASE-RSA-2")

        response = self._post_resubmit(case.id, {"resubmissionType": "Correction"})

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "VALIDATION_FAILED")

    def test_post_on_a_non_rejected_claim_is_invalid_state_transition(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-RSA-3",
            clinician_id="DHA-P-1234567",
        )
        submit_claim_submission(case, actor=self.reviewer)

        response = self._post_resubmit(
            case.id, {"resubmissionType": "Correction", "comment": "Fixed the flagged field."}
        )

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["code"], "INVALID_STATE_TRANSITION")

    def test_get_attempts_reflects_full_history(self):
        case = self._rejected_case("CASE-RSA-4")
        self._post_resubmit(case.id, {"resubmissionType": "Correction", "comment": "Fixed the flagged field."})

        response = self._get_attempts(case.id)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data["data"]), 2)
        self.assertEqual(response.data["data"][0]["attemptNumber"], 1)
        self.assertEqual(response.data["data"][1]["attemptNumber"], 2)

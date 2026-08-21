"""
WP-71 — Claim assembly tests.

Trigger precondition: case.status == Approved ("reviewer approves the case",
LLD §6.4 p.87). Upstream gates per API Spec §5.7 p.60 block assembly before
any `claim_submission` row is created: an open `DocumentationQuery`
(`QUERY_OPEN`), a service line that isn't `doc_ready`, and a missing
authorization reference on an auth-required service line — these are three
distinct gates, not one (see MOCK-DATA-LEDGER.md "Corrections").
"""
from __future__ import annotations

from django.test import TestCase

from apps.claim_submission.exceptions import ClaimAssemblyBlocked
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.services import (
    assemble_claim_submission,
    build_canonical_claim,
    preview_claim_submission,
)
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_open_documentation_query,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.common.enums import CaseStatus, ClaimSubmissionStatus, QueryStatus
from apps.common.tenancy import set_tenant_context


class ClaimAssemblyTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("assembly-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-CS", "Claim Submission Test Payer")
        self.reviewer = make_reviewer(self.tenant, "cs.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-CS-1", emirates_id="784-1990-1111111-1", full_name="Yousef Al Marri"
        )

    def test_assemble_creates_claim_submission_in_scrubbing_status(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-1")

        submission = assemble_claim_submission(case, actor=self.reviewer)

        self.assertEqual(submission.status, ClaimSubmissionStatus.SCRUBBING)
        self.assertEqual(submission.case_id, case.id)
        self.assertEqual(submission.claim_id, case.case_ref)
        self.assertEqual(submission.payer_id, self.payer.id)
        self.assertEqual(submission.gross_aed, submission.net_aed)
        self.assertGreater(submission.net_aed, 0)

    def test_assemble_is_idempotent_while_scrubbing(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-2")

        first = assemble_claim_submission(case, actor=self.reviewer)
        second = assemble_claim_submission(case, actor=self.reviewer)

        self.assertEqual(first.id, second.id)
        self.assertEqual(ClaimSubmission.objects.filter(case=case).count(), 1)

    def test_assemble_blocked_when_case_not_approved(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-3", status=CaseStatus.PENDING
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("reviewer-approved" in b for b in ctx.exception.blockers))
        self.assertEqual(ctx.exception.error_code, "INVALID_STATE_TRANSITION")
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

    def test_assemble_blocked_when_service_line_not_doc_ready(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-4", doc_ready=False
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("documentation query" in b for b in ctx.exception.blockers))
        self.assertEqual(ctx.exception.error_code, "DOMAIN_RULE_VIOLATION")
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

    def test_assemble_blocked_when_documentation_query_open(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-QO-1")
        query = make_open_documentation_query(case, self.reviewer)

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("QUERY_OPEN" in b and str(query.id) in b for b in ctx.exception.blockers))
        self.assertEqual(ctx.exception.error_code, "QUERY_OPEN")
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

    def test_assemble_allowed_when_documentation_query_closed(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-QO-2")
        query = make_open_documentation_query(case, self.reviewer)
        query.status = QueryStatus.CLOSED
        query.save(update_fields=["status"])

        submission = assemble_claim_submission(case, actor=self.reviewer)
        self.assertEqual(submission.status, ClaimSubmissionStatus.SCRUBBING)

    def test_assemble_blocked_when_auth_required_reference_missing(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-CS-5",
            auth_required=True,
            prior_authorization_id=None,
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("prior" in b.lower() and "authorization" in b.lower() for b in ctx.exception.blockers))
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

    def test_assemble_allowed_when_auth_required_reference_present(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-CS-6",
            auth_required=True,
            prior_authorization_id="PA-CS-6",
        )

        submission = assemble_claim_submission(case, actor=self.reviewer)
        self.assertEqual(submission.status, ClaimSubmissionStatus.SCRUBBING)

    def test_assemble_blocked_when_no_diagnosis(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-7", with_diagnosis=False
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("diagnos" in b.lower() for b in ctx.exception.blockers))

    def test_assemble_blocked_when_no_service_line(self):
        case = make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-8", with_service_line=False
        )

        with self.assertRaises(ClaimAssemblyBlocked) as ctx:
            assemble_claim_submission(case, actor=self.reviewer)

        self.assertTrue(any("service line" in b.lower() for b in ctx.exception.blockers))

    def test_build_canonical_claim_returns_wp41_valid_claim(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-9")

        claim_dict = build_canonical_claim(case)

        self.assertEqual(claim_dict["resourceType"], "Claim")
        self.assertEqual(claim_dict["use"], "claim")
        self.assertEqual(len(claim_dict["item"]), 1)

    def test_preview_does_not_persist_a_claim_submission_row(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CS-10")

        claim_dict = preview_claim_submission(case)

        self.assertEqual(claim_dict["resourceType"], "Claim")
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

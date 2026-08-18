"""
WP-74 — PKI digital signing tests.

Verifies the mock signer (`apps/claim_submission/signing.py` — see its
module docstring for why it's a documented mock, not a real KMS signature)
produces the shape API Spec §5.7 p.60's `Submission.signature` expects
(`signerLicenceId`, `signedAt`, `algorithm`), is deterministic per payload,
and that `services.sign_claim_submission` wires WP-73 rendering into it
correctly without persisting anything (that's WP-75's job).
"""
from __future__ import annotations

from django.test import TestCase
from django.utils import timezone

from apps.claim_submission.services import sign_claim_submission
from apps.claim_submission.signing import MOCK_SIGNING_ALGORITHM, sign_claim_submission_xml
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.common.tenancy import set_tenant_context


class SignClaimSubmissionXmlTests(TestCase):
    """Unit tests for the pure `signing.sign_claim_submission_xml` function."""

    def test_signature_carries_the_documented_fields(self):
        before = timezone.now()
        signature = sign_claim_submission_xml("<Claim.Submission/>", facility_license="DHA-F-1234567")
        after = timezone.now()

        self.assertEqual(signature.signer_licence_id, "DHA-F-1234567")
        self.assertEqual(signature.algorithm, MOCK_SIGNING_ALGORITHM)
        self.assertTrue(before <= signature.signed_at <= after)
        self.assertTrue(signature.reference.startswith("mock-sig:"))

    def test_reference_is_deterministic_for_the_same_xml(self):
        sig_a = sign_claim_submission_xml("<Claim.Submission>A</Claim.Submission>", facility_license="DHA-F-0000001")
        sig_b = sign_claim_submission_xml("<Claim.Submission>A</Claim.Submission>", facility_license="DHA-F-0000001")

        self.assertEqual(sig_a.reference, sig_b.reference)

    def test_reference_differs_for_different_xml(self):
        sig_a = sign_claim_submission_xml("<Claim.Submission>A</Claim.Submission>", facility_license="DHA-F-0000001")
        sig_b = sign_claim_submission_xml("<Claim.Submission>B</Claim.Submission>", facility_license="DHA-F-0000001")

        self.assertNotEqual(sig_a.reference, sig_b.reference)

    def test_rejects_empty_xml(self):
        with self.assertRaises(ValueError):
            sign_claim_submission_xml("", facility_license="DHA-F-0000001")

    def test_rejects_missing_facility_license(self):
        with self.assertRaises(ValueError):
            sign_claim_submission_xml("<Claim.Submission/>", facility_license="")


class SignClaimSubmissionServiceTests(TestCase):
    """Integration test for the WP-73 -> WP-74 orchestration in services.py."""

    def setUp(self):
        self.tenant = make_tenant("sign-test", facility_license="DHA-F-9998887")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS901", "Sign Test Payer")
        self.reviewer = make_reviewer(self.tenant, "sign.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-SIGN-1", emirates_id="784-1990-3333333-1", full_name="Omar Al Marzooqi"
        )

    def test_sign_claim_submission_renders_and_signs_consistently(self):
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-SIGN-1")

        xml_text, signature, submission = sign_claim_submission(case)

        self.assertIn("<Claim.Submission", xml_text)
        self.assertEqual(signature.signer_licence_id, "DHA-F-9998887")
        self.assertEqual(submission.claim_id, case.case_ref)

        # Re-signing the same, unchanged claim yields the same reference —
        # the mock is a pure function of the payload, not of wall-clock time.
        xml_text_2, signature_2, _ = sign_claim_submission(case)
        self.assertEqual(xml_text, xml_text_2)
        self.assertEqual(signature.reference, signature_2.reference)

    def test_sign_works_before_assembly_has_ever_run(self):
        """Mirrors `preview_claim_submission_xml`'s own "works pre-assembly"
        guarantee (API Spec §5.7 p.62) — signing a preview must not require
        `assemble_claim_submission` to have run first."""
        case = make_approved_case(self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-SIGN-2")

        xml_text, signature, submission = sign_claim_submission(case)

        self.assertIn("<Claim.Submission", xml_text)
        self.assertIsNotNone(signature.reference)
        # `submission.pk` is always non-None (UUID default is assigned
        # client-side on instantiation, not on save) — the real assertion is
        # that nothing was ever written to the database.
        self.assertFalse(ClaimSubmission.objects.filter(case=case).exists())

"""
WP-73 — `Claim.Submission` XML generation tests.

Verifies the field-level mapping table in LLD §4.3.1 p.78 is followed
exactly (source column -> XML element) and that the rendered document
validates against the draft XSD (apps/claim_submission/xsd/ — see its and
xml_builder.py's own "NOT authoritative" notes).
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from decimal import Decimal

from django.test import TestCase

from apps.claim_submission.services import assemble_claim_submission
from apps.claim_submission.tests._fixtures import (
    make_approved_case,
    make_patient,
    make_payer,
    make_reviewer,
    make_tenant,
)
from apps.claim_submission.xml_builder import (
    claim_submission_xml,
    render_claim_submission_xml,
    validate_claim_submission_xml,
)
from apps.claims.models import ActivityObservation, Tpa
from apps.common.tenancy import set_tenant_context


class ClaimSubmissionXmlTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("xml-test", facility_license="DHA-F-7654321")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("INS900", "XML Test Payer")
        self.reviewer = make_reviewer(self.tenant, "xml.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-XML-1", emirates_id="784-1990-2222222-1", full_name="Fatima Al Suwaidi"
        )

    def _case(self, **kwargs):
        return make_approved_case(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref=kwargs.pop("case_ref", "CASE-XML-1"), **kwargs
        )

    def test_xml_is_well_formed_and_xsd_valid(self):
        case = self._case()
        submission = assemble_claim_submission(case, actor=self.reviewer)

        xml_text = render_claim_submission_xml(case, submission)

        ET.fromstring(xml_text)  # raises on malformed XML
        self.assertEqual(validate_claim_submission_xml(xml_text), [])

    def test_header_and_claim_fields_follow_lld_4_3_1_mapping(self):
        case = self._case(case_ref="CASE-XML-2")
        submission = assemble_claim_submission(case, actor=self.reviewer)

        xml_text = claim_submission_xml(case, submission)
        root = ET.fromstring(xml_text)

        header = root.find("Header")
        self.assertEqual(header.findtext("SenderID"), "DHA-F-7654321")
        # No TPA on this coverage -> falls back to the payer's own code.
        self.assertEqual(header.findtext("ReceiverID"), "INS900")
        self.assertEqual(header.findtext("DispositionFlag"), submission.disposition_flag)
        self.assertEqual(header.findtext("RecordCount"), "1")

        claim_el = root.find("Claim")
        self.assertEqual(claim_el.findtext("ID"), submission.claim_id)
        self.assertEqual(claim_el.findtext("MemberID"), case.coverage.get_member_id())
        self.assertEqual(claim_el.findtext("PayerID"), "INS900")
        self.assertEqual(claim_el.findtext("ProviderID"), "DHA-F-7654321")
        self.assertEqual(claim_el.findtext("EmiratesIDNumber"), self.patient.get_emirates_id())
        self.assertEqual(Decimal(claim_el.findtext("Gross")), submission.gross_aed)
        self.assertEqual(Decimal(claim_el.findtext("PatientShare")), submission.patient_share_aed)
        self.assertEqual(Decimal(claim_el.findtext("Net")), submission.net_aed)

        encounter_el = claim_el.find("Encounter")
        self.assertEqual(encounter_el.findtext("FacilityID"), "DHA-F-7654321")
        self.assertEqual(encounter_el.findtext("Type"), "1")  # Outpatient
        self.assertEqual(encounter_el.findtext("PatientID"), self.patient.mrn)

        diagnosis_el = claim_el.find("Diagnosis")
        self.assertEqual(diagnosis_el.findtext("Type"), "Principal")

        activity_el = claim_el.find("Activity")
        self.assertEqual(activity_el.findtext("Type"), "3")  # CPT
        self.assertEqual(activity_el.findtext("Clinician"), "DR-CS-1")

    def test_receiver_id_uses_tpa_when_coverage_is_routed_through_one(self):
        tpa, _ = Tpa.objects.get_or_create(tpa_code="TPA900", defaults={"name": "XML Test TPA"})
        case = self._case(case_ref="CASE-XML-3")
        case.coverage.tpa = tpa
        case.coverage.save()
        submission = assemble_claim_submission(case, actor=self.reviewer)

        xml_text = claim_submission_xml(case, submission)
        root = ET.fromstring(xml_text)

        self.assertEqual(root.find("Header").findtext("ReceiverID"), "TPA900")

    def test_activity_carries_its_service_lines_observations(self):
        case = self._case(case_ref="CASE-XML-4")
        submission = assemble_claim_submission(case, actor=self.reviewer)
        line = case.service_lines.first()
        from apps.claims.models import RefObservationCode

        obs_code, _ = RefObservationCode.objects.get_or_create(
            code="PresentingComplaint", defaults={"description": "Presenting complaint"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant, service_line=line, obs_type="Text", code=obs_code, value="Sore throat"
        )

        xml_text = claim_submission_xml(case, submission)
        root = ET.fromstring(xml_text)

        obs_el = root.find("Claim").find("Activity").find("Observation")
        self.assertIsNotNone(obs_el)
        self.assertEqual(obs_el.findtext("Type"), "Text")
        self.assertEqual(obs_el.findtext("Code"), "PresentingComplaint")
        self.assertEqual(obs_el.findtext("Value"), "Sore throat")

    def test_missing_encounter_raises(self):
        case = self._case(case_ref="CASE-XML-5")
        submission = assemble_claim_submission(case, actor=self.reviewer)
        case.encounter = None
        case.save()

        with self.assertRaises(ValueError):
            claim_submission_xml(case, submission)

    def test_validate_rejects_structurally_broken_xml(self):
        broken = "<Claim.Submission><Header></Header></Claim.Submission>"
        errors = validate_claim_submission_xml(broken)
        self.assertTrue(errors)

    def test_resubmission_element_is_omitted_by_default(self):
        """WP-78 (LLD §3.9.3): a first-time submission/preview must never
        carry a `<Resubmission>` element."""
        case = self._case(case_ref="CASE-XML-6")
        submission = assemble_claim_submission(case, actor=self.reviewer)

        xml_text = claim_submission_xml(case, submission)
        root = ET.fromstring(xml_text)

        self.assertIsNone(root.find("Claim").find("Resubmission"))

    def test_resubmission_element_carries_type_comment_attachment(self):
        from apps.claim_submission.models import Resubmission
        from apps.common.enums import PreAuthDecision, ResubmissionType

        case = self._case(case_ref="CASE-XML-7")
        submission = assemble_claim_submission(case, actor=self.reviewer)
        resubmission = Resubmission(
            tenant_id=self.tenant.id,
            case=case,
            claim_submission=submission,
            corrected_decision=PreAuthDecision.APPROVE,
            resubmission_type=ResubmissionType.CORRECTION,
            comment="Corrected the clinician license format.",
            attachment_s3_key="eclaim/mock/attachment.pdf",
        )

        xml_text = render_claim_submission_xml(case, submission, resubmission=resubmission)
        root = ET.fromstring(xml_text)

        resub_el = root.find("Claim").find("Resubmission")
        self.assertIsNotNone(resub_el)
        self.assertEqual(resub_el.findtext("Type"), "Correction")
        self.assertEqual(resub_el.findtext("Comment"), "Corrected the clinician license format.")
        self.assertEqual(resub_el.findtext("Attachment"), "eclaim/mock/attachment.pdf")

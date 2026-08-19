"""
WP-45 — Claim.Submission XML generation tests.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from xml.etree import ElementTree as ET

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claim_submission.models import ClaimSubmission, EclaimPayload
from apps.claims.models import (
    ActivityObservation,
    Coverage,
    DictCpt,
    DictIcd10cm,
    Diagnosis,
    Patient,
    Payer,
    RefObservationCode,
    ServiceLine,
    Tpa,
)
from apps.common.enums import (
    AgentDecisionValue,
    DiagnosisType,
    EncounterType,
    PayerType,
    RiskLevel,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.integrations.edch.exceptions import EdchClaimSubmissionError
from apps.integrations.edch.outbound.claim_submission import generate_claim_submission
from apps.integrations.edch.xml.amount_rules import validate_claim_amounts
from apps.integrations.edch.xml.claim_submission_builder import (
    CLAIM_SUBMISSION_XSD,
    activity_type_and_code,
    build_claim_submission_xml,
    eclaim_date,
)


class AmountRuleTests(SimpleTestCase):
    def test_net_must_equal_sum_of_activities(self):
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            validate_claim_amounts(
                gross=Decimal("200.00"),
                patient_share=Decimal("50.00"),
                net=Decimal("140.00"),
                activity_nets=[Decimal("100.00"), Decimal("50.00")],
            )
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-016")

    def test_gross_must_cover_share_plus_net(self):
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            validate_claim_amounts(
                gross=Decimal("100.00"),
                patient_share=Decimal("50.00"),
                net=Decimal("150.00"),
                activity_nets=[Decimal("150.00")],
            )
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-014")

    def test_balanced_amounts_pass(self):
        validate_claim_amounts(
            gross=Decimal("200.00"),
            patient_share=Decimal("50.00"),
            net=Decimal("150.00"),
            activity_nets=[Decimal("100.00"), Decimal("50.00")],
        )


class ActivityTypingTests(SimpleTestCase):
    def test_office_visit_is_consultation_type_8_code_9(self):
        self.assertEqual(activity_type_and_code("99213"), ("8", "9"))

    def test_mri_is_procedure_type_3(self):
        self.assertEqual(activity_type_and_code("72148"), ("3", "72148"))


class ClaimSubmissionBuilderTests(SimpleTestCase):
    def _kwargs(self, **overrides):
        base = dict(
            sender_id="DHA-LIC-1",
            receiver_id="TPA-1",
            payer_id="INS-1",
            provider_id="DHA-LIC-1",
            claim_id="CASE-1",
            member_id="MEM-1",
            emirates_id="784-1990-1234567-1",
            disposition_flag="TEST",
            transaction_date=date(2026, 8, 17),
            encounter_type=EncounterType.OUTPATIENT,
            encounter_start=date(2026, 8, 16),
            encounter_end=None,
            facility_id="FAC-1",
            diagnoses=[{"type": "Principal", "code": "J02.9"}],
            activities=[
                {
                    "id": "1",
                    "start": date(2026, 8, 16),
                    "code": "99213",
                    "quantity": Decimal("1"),
                    "net": Decimal("150.00"),
                    "clinician": "DR-1",
                    "observations": [
                        {
                            "type": "Text",
                            "code": "PresentingComplaint",
                            "value": "Sore throat",
                            "value_type": "String",
                        }
                    ],
                }
            ],
            gross=Decimal("150.00"),
            patient_share=Decimal("0.00"),
            net=Decimal("150.00"),
        )
        base.update(overrides)
        return base

    def test_xml_shape_and_ids(self):
        rendered = build_claim_submission_xml(**self._kwargs())
        root = ET.fromstring(rendered.xml_bytes)
        self.assertEqual(root.tag, "Claim.Submission")
        schema = root.get("{http://www.w3.org/2001/XMLSchema-instance}noNamespaceSchemaLocation")
        self.assertEqual(schema, CLAIM_SUBMISSION_XSD)
        self.assertEqual(root.find("Header/SenderID").text, "DHA-LIC-1")
        self.assertEqual(root.find("Header/ReceiverID").text, "TPA-1")
        self.assertEqual(root.find("Header/DispositionFlag").text, "TEST")
        self.assertEqual(root.find("Header/RecordCount").text, "1")
        self.assertEqual(root.find("Header/TransactionDate").text, "17/08/2026")
        self.assertEqual(root.find("Claim/PayerID").text, "INS-1")
        self.assertEqual(root.find("Claim/EmiratesIDNumber").text, "784-1990-1234567-1")
        self.assertEqual(root.find("Claim/Encounter/Type").text, "1")
        self.assertEqual(root.find("Claim/Diagnosis/Type").text, "Principal")
        self.assertEqual(root.find("Claim/Activity/Type").text, "8")
        self.assertEqual(root.find("Claim/Activity/Code").text, "9")
        self.assertEqual(root.find("Claim/Activity/Observation/Code").text, "PresentingComplaint")
        self.assertEqual(rendered.xml_bytes.count(b"<?xml"), 1)
        self.assertNotIn("MEM-1", repr(rendered))

    def test_two_principals_blocked(self):
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            build_claim_submission_xml(
                **self._kwargs(
                    diagnoses=[
                        {"type": "Principal", "code": "J02.9"},
                        {"type": "Principal", "code": "R05"},
                    ]
                )
            )
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-017")

    def test_missing_activity_blocked(self):
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            build_claim_submission_xml(**self._kwargs(activities=[]))
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-040")

    def test_invalid_disposition_blocked(self):
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            build_claim_submission_xml(**self._kwargs(disposition_flag="DEMO"))
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-018")

    def test_transaction_date_format(self):
        self.assertEqual(eclaim_date(date(2026, 1, 5), field="TransactionDate"), "05/01/2026")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class ClaimSubmissionFromCaseTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-45 Facility",
            slug="wp45-edch",
            facility_license="DHA-LIC-WP45-001",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp45@example.com",
            display_name="WP45",
            tenant=self.tenant,
            cognito_sub="sub-wp45",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP45",
            name="Daman",
            license="INS-DAMAN-WP45",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(
            tpa_code="TPA-NC-WP45", name="Nextcare", active=True
        )
        self.patient = Patient(tenant=self.tenant, mrn="MRN-WP45")
        self.patient.set_emirates_id("784-1992-7654321-1")
        self.patient.set_full_name("Ahmed Test")
        self.patient.save()
        self.coverage = Coverage(
            tenant=self.tenant,
            patient=self.patient,
            payer=self.payer,
            tpa=self.tpa,
        )
        self.coverage.set_member_id("MEM-WP45-SECRET")
        self.coverage.save()
        self.visit = Visit.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-WP45",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            coverage=self.coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-WP45",
            clinician_id="DR-WP45",
            encounter_type=EncounterType.OUTPATIENT,
            start_at=timezone.now(),
        )
        self.encounter.set_presenting_complaint("Sore throat and mild fever")
        self.encounter.save()
        note = ConsultationNote.objects.create(
            tenant=self.tenant, visit=self.visit, encounter=self.encounter
        )
        from apps.claims.models import Case

        self.case = Case.objects.create(
            tenant=self.tenant,
            case_ref="CASE-WP45-1",
            patient=self.patient,
            coverage=self.coverage,
            encounter=self.encounter,
            visit=self.visit,
            consultation_note=note,
            payer=self.payer,
            service_summary="OPD consultation + MRI",
            risk_level=RiskLevel.LOW,
            readiness_score=90,
            agent_decision=AgentDecisionValue.APPROVE,
            agent_explanation="ok",
            sla_minutes_remaining=100,
        )
        self.encounter.case = self.case
        self.encounter.save()
        icd, _ = DictIcd10cm.objects.get_or_create(
            code="J02.9-WP45", defaults={"description": "Pharyngitis"}
        )
        Diagnosis.objects.create(
            tenant=self.tenant,
            case=self.case,
            encounter=self.encounter,
            code=icd,
            description="Pharyngitis",
            type=DiagnosisType.PRINCIPAL,
            is_primary=True,
            ordinal=1,
        )
        consult, _ = DictCpt.objects.get_or_create(
            code="99213", defaults={"description": "Office visit"}
        )
        mri, _ = DictCpt.objects.get_or_create(
            code="72148", defaults={"description": "MRI lumbar spine"}
        )
        self.line1 = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=consult,
            description="Office visit",
            quantity=Decimal("1.00"),
            net_aed=Decimal("150.00"),
            clinician_id="DR-WP45",
            requested_amount_aed=Decimal("150.00"),
        )
        self.line2 = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=mri,
            description="MRI lumbar spine",
            quantity=Decimal("1.00"),
            net_aed=Decimal("900.00"),
            clinician_id="DR-WP45",
            requested_amount_aed=Decimal("900.00"),
        )
        bps, _ = RefObservationCode.objects.get_or_create(
            code="BPS", defaults={"description": "Systolic BP", "value_type": "quantity"}
        )
        bpd, _ = RefObservationCode.objects.get_or_create(
            code="BPD", defaults={"description": "Diastolic BP", "value_type": "quantity"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.line1,
            obs_type="vital-sign",
            code=bps,
            value="120",
            value_type="quantity",
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.line1,
            obs_type="vital-sign",
            code=bpd,
            value="80",
            value_type="quantity",
        )

    def test_case_renders_valid_claim_submission(self):
        result = generate_claim_submission(self.case, persist=False)
        root = ET.fromstring(result.xml_bytes)
        self.assertEqual(root.find("Header/SenderID").text, "DHA-LIC-WP45-001")
        self.assertEqual(root.find("Header/ReceiverID").text, "TPA-NC-WP45")
        self.assertEqual(root.find("Claim/PayerID").text, "INS-DAMAN-WP45")
        self.assertEqual(root.find("Claim/ID").text, "CASE-WP45-1")
        self.assertEqual(root.find("Claim/MemberID").text, "MEM-WP45-SECRET")
        self.assertEqual(root.find("Claim/EmiratesIDNumber").text, "784-1992-7654321-1")
        self.assertEqual(root.find("Claim/Net").text, "1050.00")
        self.assertEqual(root.find("Claim/Gross").text, "1050.00")
        self.assertEqual(root.find("Header/DispositionFlag").text, "TEST")
        activities = root.findall("Claim/Activity")
        self.assertEqual(len(activities), 2)
        self.assertEqual(activities[0].find("Type").text, "8")
        self.assertEqual(activities[0].find("Code").text, "9")
        self.assertEqual(activities[1].find("Type").text, "3")
        self.assertEqual(activities[1].find("Code").text, "72148")
        obs_codes = [o.find("Code").text for o in activities[0].findall("Observation")]
        self.assertIn("PresentingComplaint", obs_codes)
        self.assertIn("BPS", obs_codes)
        self.assertIn("BPD", obs_codes)
        self.assertNotIn("MEM-WP45-SECRET", repr(result))

    def test_persists_eclaim_payload_metadata(self):
        submission = ClaimSubmission.objects.create(
            tenant=self.tenant,
            case=self.case,
            claim_id=self.case.case_ref,
            payer=self.payer,
            tpa=self.tpa,
            gross_aed=Decimal("1200.00"),
            patient_share_aed=Decimal("150.00"),
            net_aed=Decimal("1050.00"),
            disposition_flag="PRODUCTION",
        )
        result = generate_claim_submission(self.case, submission=submission, persist=True)
        self.assertIsNotNone(result.eclaim_payload_id)
        row = EclaimPayload.objects.get(pk=result.eclaim_payload_id)
        self.assertEqual(row.sender_id, "DHA-LIC-WP45-001")
        self.assertEqual(row.receiver_id, "TPA-NC-WP45")
        self.assertTrue(row.xml_s3_key.startswith("edch/unsigned/"))
        root = ET.fromstring(result.xml_bytes)
        # TEST environment must not emit PRODUCTION (ECL-VR-018).
        self.assertEqual(root.find("Header/DispositionFlag").text, "TEST")
        self.assertEqual(root.find("Claim/Gross").text, "1200.00")
        self.assertEqual(root.find("Claim/PatientShare").text, "150.00")

    def test_unbalanced_submission_gross_blocked(self):
        submission = ClaimSubmission.objects.create(
            tenant=self.tenant,
            case=self.case,
            claim_id="CASE-WP45-BAD",
            payer=self.payer,
            tpa=self.tpa,
            gross_aed=Decimal("10.00"),
            patient_share_aed=Decimal("150.00"),
            net_aed=Decimal("1050.00"),
        )
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            generate_claim_submission(self.case, submission=submission, persist=False)
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-014")
        self.assertEqual(EclaimPayload.objects.count(), 0)

    def test_xsd_declaration_and_schema_file(self):
        from apps.integrations.edch.xml.claim_submission_builder import (
            CLAIM_SUBMISSION_XSD_PATH,
            assert_claim_submission_xsd,
        )

        result = generate_claim_submission(self.case, persist=False)
        assert_claim_submission_xsd(result.xml_bytes)
        self.assertTrue(CLAIM_SUBMISSION_XSD_PATH.is_file())

    def test_submit_correlates_and_emits_claim_submitted(self):
        from apps.common.enums import ClaimSubmissionStatus
        from apps.integrations.edch.events import CLAIM_SUBMITTED, edch_domain_event
        from apps.integrations.edch.models import EdchCorrelation, EdchCorrelationPurpose
        from apps.integrations.edch.outbound.claim_submission import submit_claim_submission

        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        edch_domain_event.connect(_handler)
        try:
            result = submit_claim_submission(self.case, dispatch=False)
        finally:
            edch_domain_event.disconnect(_handler)

        self.assertTrue(result.queued)
        self.assertTrue(result.correlation_id)
        self.assertTrue((result.payload or {}).get("brvr_passed"))
        self.assertIn("<Claim.Submission", (result.payload or {}).get("xml") or "")
        row = EdchCorrelation.objects.get(correlation_id=result.correlation_id)
        self.assertEqual(row.purpose, EdchCorrelationPurpose.CLAIM_SUBMISSION)
        self.assertTrue(row.payload.get("xml"))
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], CLAIM_SUBMITTED)
        self.assertNotIn("MEM-WP45-SECRET", str(captured[0]))
        self.assertNotIn("MEM-WP45-SECRET", repr(result))
        submission = ClaimSubmission.objects.get(case=self.case)
        self.assertEqual(submission.status, ClaimSubmissionStatus.SUBMITTED)
        self.assertTrue(result.eclaim_payload_id)
        self.assertTrue(
            EclaimPayload.objects.get(pk=result.eclaim_payload_id).xml_s3_key.startswith(
                "edch/unsigned/"
            )
        )

    def test_sign_then_dispatch_updates_signed_s3_key(self):
        from unittest.mock import patch

        from apps.integrations.edch.models import EdchCorrelationStatus
        from apps.integrations.edch.outbound.claim_submission import submit_claim_submission
        from apps.integrations.edch.signing.pki import SignedXml
        from apps.integrations.edch.transport.soap_client import TransportAck

        calls = []

        def fake_sign(xml_bytes, **kwargs):
            calls.append("sign")
            return SignedXml(
                xml_bytes=xml_bytes + b"<!--signed-->",
                digest_hex="ab",
                signature_ref="sha256:ab",
                certificate_cn="cn",
                key_id="k",
                sender_id="DHA-LIC-WP45-001",
                signed_by="medexa",
            )

        def fake_upload(session, body):
            calls.append("upload")
            self.assertIn(b"<!--signed-->", body)
            return TransportAck(
                ok=True,
                transaction_id="tx-cs-1",
                operation="UploadTransaction",
                http_status=200,
            )

        with (
            patch(
                "apps.integrations.edch.signing.pki.sign_xml", side_effect=fake_sign
            ),
            patch(
                "apps.integrations.edch.outbound.claim_submission.upload_transaction",
                side_effect=fake_upload,
            ),
            patch(
                "apps.integrations.edch.outbound.claim_submission.EdchClient.get_session",
                return_value=type("S", (), {"sender_id": "DHA-LIC-WP45-001"})(),
            ),
        ):
            result = submit_claim_submission(self.case, dispatch=True)
        self.assertEqual(calls, ["sign", "upload"])
        self.assertTrue(result.signed)
        self.assertFalse(result.queued)
        self.assertEqual(result.status, EdchCorrelationStatus.AWAITING_RESPONSE)
        payload = EclaimPayload.objects.get(pk=result.eclaim_payload_id)
        self.assertTrue(payload.xml_s3_key.startswith("edch/signed/"))
        self.assertEqual(payload.signature_ref, "sha256:ab")

    def test_non_pdf_attachment_blocked(self):
        file_code, _ = RefObservationCode.objects.get_or_create(
            code="File", defaults={"description": "Attachment", "value_type": "File"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.line1,
            obs_type="File",
            code=file_code,
            value="scan.jpg",
            value_type="File",
            file_s3_key="edch/attachments/scan.jpg",
        )
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            generate_claim_submission(self.case, persist=False)
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-001")

    def test_api_returns_202(self):
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(user=self.user)
        response = client.post(
            "/api/integrations/edch/claim-submission/",
            {"caseId": str(self.case.id)},
            format="json",
            HTTP_IDEMPOTENCY_KEY="claim-1",
        )
        self.assertEqual(response.status_code, 202)
        body = response.json()
        self.assertIn("operationId", body)
        self.assertEqual(response["Location"], body["statusUrl"])
        status = client.get(
            f"/api/integrations/edch/claim-submission/status/{body['operationId']}/"
        )
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["status"], "SUCCEEDED")

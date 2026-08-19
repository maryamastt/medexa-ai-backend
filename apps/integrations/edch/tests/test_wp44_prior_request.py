"""WP-44 — Prior.Request outbound tests."""
from __future__ import annotations

from decimal import Decimal
from xml.etree import ElementTree as ET

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import (
    Coverage,
    DictCpt,
    DictIcd10cm,
    Diagnosis,
    Patient,
    Payer,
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
from apps.integrations.edch.models import EdchCorrelation, EdchCorrelationPurpose, EdchCorrelationStatus
from apps.integrations.edch.outbound.prior_request import generate_prior_request
from apps.preauth.models import AuthorizationRequest


class PriorRequestFixtureMixin:
    def setUp(self):
        super().setUp()
        self.tenant = Tenant.objects.create(
            name="WP-44 Facility",
            slug="wp44-edch",
            facility_license="DHA-LIC-WP44",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp44@example.com",
            display_name="WP44",
            tenant=self.tenant,
            cognito_sub="sub-wp44",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP44",
            name="Daman",
            license="INS-DAMAN-WP44",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(tpa_code="TPA-WP44", name="TPA", active=True)
        self.patient = Patient(tenant=self.tenant, mrn="MRN-WP44")
        self.patient.set_emirates_id("784-1992-7654321-1")
        self.patient.set_full_name("Ahmed Test")
        self.patient.save()
        self.coverage = Coverage(
            tenant=self.tenant, patient=self.patient, payer=self.payer, tpa=self.tpa
        )
        self.coverage.set_member_id("MEM-WP44-SECRET")
        self.coverage.save()
        self.visit = Visit.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-WP44",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            coverage=self.coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-WP44",
            clinician_id="DR-WP44",
            encounter_type=EncounterType.OUTPATIENT,
            start_at=timezone.now(),
        )
        self.encounter.set_presenting_complaint("Sore throat")
        self.encounter.save()
        note = ConsultationNote.objects.create(
            tenant=self.tenant, visit=self.visit, encounter=self.encounter
        )
        from apps.claims.models import Case

        self.case = Case.objects.create(
            tenant=self.tenant,
            case_ref="CASE-WP44-1",
            patient=self.patient,
            coverage=self.coverage,
            encounter=self.encounter,
            visit=self.visit,
            consultation_note=note,
            payer=self.payer,
            service_summary="OPD consultation",
            risk_level=RiskLevel.LOW,
            readiness_score=90,
            agent_decision=AgentDecisionValue.APPROVE,
            agent_explanation="ok",
            sla_minutes_remaining=100,
        )
        icd, _ = DictIcd10cm.objects.get_or_create(
            code="J02.9-WP44", defaults={"description": "Pharyngitis"}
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
        self.line = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=consult,
            description="Office visit",
            quantity=Decimal("1.00"),
            net_aed=Decimal("150.00"),
            clinician_id="DR-WP44",
            requested_amount_aed=Decimal("150.00"),
        )
        AuthorizationRequest.objects.create(
            tenant=self.tenant,
            case=self.case,
            requirement="Required",
        )


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class PriorRequestOutboundTests(PriorRequestFixtureMixin, TestCase):
    def test_renders_prior_request_xml_and_correlation(self):
        result = generate_prior_request(self.case, persist=False, dispatch=False)
        self.assertTrue(result.correlation_id)
        self.assertEqual(result.authorization_id, "CASE-WP44-1")
        self.assertTrue(result.queued)
        row = EdchCorrelation.objects.get(correlation_id=result.correlation_id)
        self.assertEqual(row.purpose, EdchCorrelationPurpose.PRIOR_REQUEST)
        self.assertEqual(row.status, EdchCorrelationStatus.QUEUED)
        self.assertEqual(row.case_id, self.case.id)
        self.assertNotIn("MEM-WP44-SECRET", repr(result))

    def test_idempotent_in_flight_correlation(self):
        first = generate_prior_request(self.case, persist=False, dispatch=False)
        second = generate_prior_request(self.case, persist=False, dispatch=False)
        self.assertEqual(first.correlation_id, second.correlation_id)
        self.assertEqual(
            EdchCorrelation.objects.filter(
                case=self.case, purpose=EdchCorrelationPurpose.PRIOR_REQUEST
            ).count(),
            1,
        )

    def test_xml_shape_authorization_and_ordering_clinician(self):
        from apps.integrations.edch.routing.payer_router import resolve_payer_route
        from apps.integrations.edch.xml.prior_request_builder import build_prior_request_xml

        route = resolve_payer_route(self.payer, self.tpa)
        rendered = build_prior_request_xml(
            sender_id="DHA-LIC-WP44",
            receiver_id=route.receiver_id,
            payer_id=route.payer_id,
            provider_id="DHA-LIC-WP44",
            authorization_id=self.case.case_ref,
            member_id="MEM-1",
            emirates_id="784-1992-7654321-1",
            disposition_flag="TEST",
            transaction_date=timezone.localdate(),
            encounter_type=EncounterType.OUTPATIENT,
            encounter_start=self.encounter.start_at,
            encounter_end=None,
            facility_id="FAC-WP44",
            ordering_clinician="DR-WP44",
            diagnoses=[{"type": "Principal", "code": "J02.9-WP44"}],
            activities=[
                {
                    "id": self.line.activity_id,
                    "start": self.encounter.start_at,
                    "code": "99213",
                    "quantity": Decimal("1"),
                    "net": Decimal("150.00"),
                    "clinician": "DR-WP44",
                    "observations": [],
                }
            ],
            gross=Decimal("150.00"),
            patient_share=Decimal("0.00"),
            net=Decimal("150.00"),
        )
        root = ET.fromstring(rendered.xml_bytes)
        self.assertEqual(root.tag, "Prior.Request")
        self.assertEqual(root.find("Authorization/ID").text, "CASE-WP44-1")
        self.assertEqual(root.find("Authorization/OrderingClinician").text, "DR-WP44")
        self.assertEqual(root.find("Authorization/Activity/Clinician").text, "DR-WP44")
        self.assertEqual(root.find("Header/DispositionFlag").text, "TEST")

    def test_journey_xml_stored_on_correlation(self):
        result = generate_prior_request(self.case, persist=False, dispatch=False)
        row = EdchCorrelation.objects.get(correlation_id=result.correlation_id)
        xml = (row.payload or {}).get("xml") or ""
        self.assertIn("<Prior.Request", xml)
        self.assertIn("<Authorization>", xml)
        self.assertTrue((row.payload or {}).get("brvr_passed"))
        self.assertNotIn("MEM-WP44-SECRET", repr(result))

    def test_pdf_attachment_embedded_as_file_observation(self):
        from apps.claims.models import ActivityObservation, RefObservationCode

        code, _ = RefObservationCode.objects.get_or_create(
            code="File", defaults={"description": "Attachment", "value_type": "File"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.line,
            obs_type="File",
            code=code,
            value="report.pdf",
            value_type="File",
            file_s3_key="edch/attachments/report.pdf",
        )
        result = generate_prior_request(self.case, persist=False, dispatch=False)
        xml = (result.payload or {}).get("xml") or ""
        self.assertIn("report.pdf", xml)
        self.assertIn("<Type>File</Type>", xml)

    def test_non_pdf_attachment_blocked(self):
        from apps.claims.models import ActivityObservation, RefObservationCode
        from apps.integrations.edch.exceptions import EdchClaimSubmissionError

        code, _ = RefObservationCode.objects.get_or_create(
            code="File", defaults={"description": "Attachment", "value_type": "File"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.line,
            obs_type="File",
            code=code,
            value="scan.jpg",
            value_type="File",
            file_s3_key="edch/attachments/scan.jpg",
        )
        with self.assertRaises(EdchClaimSubmissionError) as ctx:
            generate_prior_request(self.case, persist=False, dispatch=False)
        self.assertEqual(ctx.exception.ecl_vr_id, "ECL-VR-001")
        self.assertEqual(EdchCorrelation.objects.count(), 0)

    def test_brvr_187_191_pass_on_valid_prior_request(self):
        from apps.common.enums import EclaimTransactionType
        from apps.integrations.edch.brvr.engine import validate_xml
        from apps.integrations.edch.brvr.importer import import_brvr_register

        import_brvr_register()
        result = generate_prior_request(self.case, persist=False, dispatch=False)
        brvr = validate_xml(
            result.xml_bytes, transaction_type=EclaimTransactionType.PRIOR_REQUEST
        )
        self.assertTrue(brvr.passed)
        for rule_id in (
            "ECL-VR-187",
            "ECL-VR-188",
            "ECL-VR-189",
            "ECL-VR-190",
            "ECL-VR-191",
        ):
            self.assertNotIn(rule_id, brvr.cited_rule_ids())

    def test_placeholder_clinician_scrub_blocked(self):
        from apps.integrations.edch.brvr.importer import import_brvr_register
        from apps.integrations.edch.exceptions import EdchScrubBlockedError

        import_brvr_register()
        self.encounter.clinician_id = "n/a"
        self.encounter.save(update_fields=["clinician_id"])
        self.line.clinician_id = "n/a"
        self.line.save(update_fields=["clinician_id"])
        with self.assertRaises(EdchScrubBlockedError) as ctx:
            generate_prior_request(self.case, persist=False, dispatch=False)
        cited = " ".join(f["ecl_vr_id"] for f in ctx.exception.findings)
        self.assertTrue("ECL-VR-191" in cited or "ECL-VR-190" in cited)
        self.assertEqual(EdchCorrelation.objects.count(), 0)

    def test_sign_then_dispatch_order(self):
        from unittest.mock import patch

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
                sender_id="DHA-LIC-WP44",
                signed_by="medexa",
            )

        def fake_upload(session, body):
            calls.append("upload")
            self.assertIn(b"<!--signed-->", body)
            return TransportAck(
                ok=True,
                transaction_id="tx-1",
                operation="UploadTransaction",
                http_status=200,
            )

        with (
            patch(
                "apps.integrations.edch.signing.pki.sign_xml", side_effect=fake_sign
            ),
            patch(
                "apps.integrations.edch.outbound.prior_request.upload_transaction",
                side_effect=fake_upload,
            ),
            patch(
                "apps.integrations.edch.outbound.prior_request.EdchClient.get_session",
                return_value=type("S", (), {"sender_id": "DHA-LIC-WP44"})(),
            ),
        ):
            result = generate_prior_request(self.case, persist=False, dispatch=True)
        self.assertEqual(calls, ["sign", "upload"])
        self.assertTrue(result.signed)
        self.assertFalse(result.queued)
        self.assertEqual(result.status, EdchCorrelationStatus.AWAITING_RESPONSE)

    def test_emits_preauth_requested(self):
        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        from apps.integrations.edch.events import PREAUTH_REQUESTED, edch_domain_event

        edch_domain_event.connect(_handler)
        try:
            generate_prior_request(self.case, persist=False, dispatch=False)
        finally:
            edch_domain_event.disconnect(_handler)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], PREAUTH_REQUESTED)
        self.assertNotIn("MEM-WP44-SECRET", str(captured[0]))


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=False,
    EDCH_LOCAL_CREDENTIALS_JSON="",
)
class PriorRequestApiTests(PriorRequestFixtureMixin, TestCase):
    def setUp(self):
        from rest_framework.test import APIClient

        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_post_returns_202(self):
        response = self.client.post(
            "/api/integrations/edch/prior-request/",
            {"caseId": str(self.case.id)},
            format="json",
            HTTP_IDEMPOTENCY_KEY="prior-1",
        )
        self.assertEqual(response.status_code, 202)
        body = response.json()
        self.assertIn("operationId", body)
        self.assertEqual(response["Location"], body["statusUrl"])
        status = self.client.get(
            f"/api/integrations/edch/prior-request/status/{body['operationId']}/"
        )
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["status"], "SUCCEEDED")
        self.assertEqual(
            EdchCorrelation.objects.filter(
                case=self.case, purpose=EdchCorrelationPurpose.PRIOR_REQUEST
            ).count(),
            1,
        )

    def test_missing_idempotency_key_rejected(self):
        response = self.client.post(
            "/api/integrations/edch/prior-request/",
            {"caseId": str(self.case.id)},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], "VALIDATION_FAILED")

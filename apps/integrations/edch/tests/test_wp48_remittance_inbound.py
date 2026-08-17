"""WP-48 — inbound Remittance.Advice translation tests."""
from __future__ import annotations

from decimal import Decimal
from xml.etree import ElementTree as ET

from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claim_submission.models import ClaimSubmission, EclaimPayload
from apps.claims.models import Case, Coverage, DictCpt, DenialCode, Patient, Payer, ServiceLine, Tpa
from apps.common.enums import (
    AgentDecisionValue,
    ClaimSubmissionStatus,
    DenialFamily,
    EncounterType,
    PayerType,
    RiskLevel,
    SubmissionStatus,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.inbound.remittance import apply_remittance_advice
from apps.integrations.edch.mappers.to_payment_reconciliation import to_era_ingest_payloads
from apps.integrations.edch.parsers.remittance_advice import parse_remittance_advice
from apps.reconciliation.models import RemitLine, Remittance


def _era_xml(*, claim_id, activity_id, txn="TXN-WP48", pay_ref="PAY-WP48", denial_code="", net="150.00", paid="150.00"):
    denial = f"<DenialCode>{denial_code}</DenialCode>" if denial_code else ""
    return (
        "<?xml version='1.0' encoding='utf-8'?>"
        "<Remittance.Advice>"
        "<Header><SenderID>INS-1</SenderID><ReceiverID>DHA-LIC-WP48</ReceiverID>"
        f"<TransactionID>{txn}</TransactionID></Header>"
        "<Payment>"
        f"<PaymentReference>{pay_ref}</PaymentReference>"
        "<DateSettlement>17/08/2026</DateSettlement>"
        "<IDPayer>IDP-1</IDPayer>"
        "</Payment>"
        "<Claim>"
        f"<ID>{claim_id}</ID>"
        "<Activity>"
        f"<ID>{activity_id}</ID><Code>99213</Code>"
        f"<Net>{net}</Net><PaymentAmount>{paid}</PaymentAmount>"
        f"{denial}"
        "</Activity>"
        "</Claim>"
        "</Remittance.Advice>"
    ).encode("utf-8")


class RemittanceAdviceParserTests(SimpleTestCase):
    def test_xml_claim_and_activity(self):
        parsed = parse_remittance_advice(_era_xml(claim_id="CASE-1", activity_id="1"))
        self.assertEqual(parsed.transaction_reference, "TXN-WP48")
        self.assertEqual(parsed.payment_reference, "PAY-WP48")
        self.assertEqual(len(parsed.claims), 1)
        self.assertEqual(parsed.claims[0].claim_id, "CASE-1")
        self.assertEqual(parsed.claims[0].activities[0].activity_id, "1")
        self.assertNotIn("MEM-SECRET", repr(parsed))


class RemittanceInboundApplyTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-48 Facility",
            slug="wp48-edch",
            facility_license="DHA-LIC-WP48",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp48@example.com",
            display_name="WP48",
            tenant=self.tenant,
            cognito_sub="sub-wp48",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP48",
            name="Daman",
            license="INS-1",
            type=PayerType.INSURANCE,
            active=True,
        )
        DenialCode.objects.get_or_create(
            code="AUTH-001",
            defaults={"description": "Authorization denied", "family": DenialFamily.AUTH},
        )
        self.tpa = Tpa.objects.create(tpa_code="TPA-WP48", name="TPA", active=True)
        consult, _ = DictCpt.objects.get_or_create(
            code="99213", defaults={"description": "Office visit"}
        )
        self.patient = Patient(tenant=self.tenant, mrn="MRN-WP48")
        self.patient.set_emirates_id("784-1990-1234567-1")
        self.patient.set_full_name("Fatima Test")
        self.patient.save()
        self.coverage = Coverage(
            tenant=self.tenant, patient=self.patient, payer=self.payer, tpa=self.tpa
        )
        self.coverage.set_member_id("MEM-WP48-SECRET")
        self.coverage.save()
        self.visit = Visit.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            coverage=self.coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            clinician_id="DR-WP48",
            encounter_type=EncounterType.OUTPATIENT,
            start_at=timezone.now(),
        )
        note = ConsultationNote.objects.create(
            tenant=self.tenant, visit=self.visit, encounter=self.encounter
        )
        self.case = Case.objects.create(
            tenant=self.tenant,
            case_ref="CASE-WP48-1",
            patient=self.patient,
            coverage=self.coverage,
            encounter=self.encounter,
            visit=self.visit,
            consultation_note=note,
            payer=self.payer,
            service_summary="OPD",
            risk_level=RiskLevel.LOW,
            readiness_score=90,
            agent_decision=AgentDecisionValue.APPROVE,
            agent_explanation="ok",
            sla_minutes_remaining=100,
            submission_status=SubmissionStatus.ACKNOWLEDGED,
        )
        self.line = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=consult,
            description="Office visit",
            quantity=Decimal("1.00"),
            net_aed=Decimal("150.00"),
            clinician_id="DR-WP48",
            requested_amount_aed=Decimal("150.00"),
        )
        self.submission = ClaimSubmission.objects.create(
            tenant=self.tenant,
            case=self.case,
            claim_id=self.case.case_ref,
            payer=self.payer,
            tpa=self.tpa,
            gross_aed=Decimal("150.00"),
            patient_share_aed=Decimal("0.00"),
            net_aed=Decimal("150.00"),
            status=ClaimSubmissionStatus.ACKNOWLEDGED,
            acknowledged_at=timezone.now(),
        )

    def test_happy_path_creates_remit_lines(self):
        result = apply_remittance_advice(
            _era_xml(
                claim_id=self.case.case_ref,
                activity_id=self.line.activity_id,
            ),
            tenant_id=self.tenant.id,
            async_recon=False,
        )
        self.assertEqual(result.claim_count, 1)
        self.assertEqual(len(result.remittance_ids), 1)
        remittance = Remittance.objects.get(pk=result.remittance_ids[0])
        self.assertEqual(remittance.transaction_reference, "TXN-WP48")
        self.assertEqual(remittance.lines.count(), 1)
        line = remittance.lines.get()
        self.assertEqual(line.activity_id, self.line.activity_id)
        self.assertEqual(line.payment_amount_aed, Decimal("150.00"))
        self.assertEqual(len(result.eclaim_payload_ids), 1)
        payload = EclaimPayload.objects.get(pk=result.eclaim_payload_ids[0])
        self.assertEqual(payload.transaction_type, "Remittance.Advice")
        self.assertTrue(payload.xml_s3_key.startswith("edch/inbound/remittance/"))

    def test_emits_remittance_received_event(self):
        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        from apps.integrations.edch.events import REMITTANCE_RECEIVED, edch_domain_event

        edch_domain_event.connect(_handler)
        try:
            apply_remittance_advice(
                _era_xml(
                    claim_id=self.case.case_ref,
                    activity_id=self.line.activity_id,
                    txn="TXN-EVT-48",
                ),
                tenant_id=self.tenant.id,
                async_recon=False,
            )
        finally:
            edch_domain_event.disconnect(_handler)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], REMITTANCE_RECEIVED)
        self.assertEqual(captured[0]["resource"]["type"], "Remittance")
        self.assertNotIn("MEM-WP48-SECRET", str(captured[0]))

    def test_invalid_denial_code_is_flagged_not_ingested_on_line(self):
        result = apply_remittance_advice(
            _era_xml(
                claim_id=self.case.case_ref,
                activity_id=self.line.activity_id,
                txn="TXN-BAD-DENIAL",
                denial_code="BOGUS-99",
            ),
            tenant_id=self.tenant.id,
            async_recon=False,
        )
        self.assertEqual(result.invalid_denial_codes, ["BOGUS-99"])
        remittance = Remittance.objects.get(pk=result.remittance_ids[0])
        line = remittance.lines.get()
        self.assertIsNone(line.denial_code_id)

    def test_valid_denial_code_is_persisted(self):
        result = apply_remittance_advice(
            _era_xml(
                claim_id=self.case.case_ref,
                activity_id=self.line.activity_id,
                txn="TXN-GOOD-DENIAL",
                denial_code="AUTH-001",
                net="150.00",
                paid="0.00",
            ),
            tenant_id=self.tenant.id,
            async_recon=False,
        )
        self.assertEqual(result.invalid_denial_codes, [])
        remittance = Remittance.objects.get(pk=result.remittance_ids[0])
        self.assertEqual(remittance.lines.get().denial_code_id, "AUTH-001")

    def test_short_paid_without_denial_adds_validation_warning(self):
        parsed = parse_remittance_advice(
            _era_xml(
                claim_id=self.case.case_ref,
                activity_id=self.line.activity_id,
                net="150.00",
                paid="100.00",
            )
        )
        payloads = to_era_ingest_payloads(parsed, message_id="TXN-SHORT")
        self.assertTrue(
            any("ECL-VR-049" in warning for warning in payloads[0].validation_warnings)
        )

    def test_duplicate_transaction_same_claim_is_idempotent(self):
        xml = _era_xml(
            claim_id=self.case.case_ref,
            activity_id=self.line.activity_id,
            txn="TXN-DUP-48",
        )
        apply_remittance_advice(xml, tenant_id=self.tenant.id, async_recon=False)
        second = apply_remittance_advice(xml, tenant_id=self.tenant.id, async_recon=False)
        self.assertTrue(second.duplicate or second.replayed or len(second.remittance_ids) == 1)
        self.assertEqual(
            Remittance.objects.filter(
                tenant=self.tenant, transaction_reference="TXN-DUP-48"
            ).count(),
            1,
        )
        self.assertEqual(RemitLine.objects.filter(tenant=self.tenant).count(), 1)

    def test_missing_claim_refuses_attach(self):
        with self.assertRaises(EdchInboundError):
            apply_remittance_advice(
                b"<Remittance.Advice><Payment><PaymentReference>P1</PaymentReference>"
                b"</Payment></Remittance.Advice>",
                tenant_id=self.tenant.id,
                async_recon=False,
            )

    def test_prior_request_root_tag_rejected_for_era(self):
        with self.assertRaises(EdchInboundError):
            parse_remittance_advice(b"<Prior.Request><Header/></Prior.Request>")

    def test_rendered_xml_has_remittance_root(self):
        root = ET.fromstring(
            _era_xml(claim_id="C1", activity_id="1").decode("utf-8")
        )
        self.assertEqual(root.tag, "Remittance.Advice")

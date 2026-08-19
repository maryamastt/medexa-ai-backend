"""WP-46 — inbound eligibility response translation tests."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, DictCpt, Payer, Tpa
from apps.common.enums import (
    EligibilityCheckType,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    NetworkStatus,
    PayerType,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.eligibility.models import EligibilityBenefit, EligibilityCheck, EligibilityCheckItem
from apps.encounters.models import Visit
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.inbound.eligibility import (
    apply_eligibility_inbound,
    apply_eligibility_response,
    apply_eligibility_timeout,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
    EdchInboundSource,
)
from apps.integrations.edch.parsers.eligibility_response import parse_eligibility_response


def _response_xml(*, correlation_id, extra_member=False, residual=True):
    second = ""
    if extra_member:
        second = (
            "<Member><MemberID>MEM-OTHER</MemberID>"
            "<EmiratesIDNumber>784-1990-0000000-1</EmiratesIDNumber>"
            "<Status>Eligible</Status></Member>"
        )
    leftover = "<PayerRemark>see booklet</PayerRemark>" if residual else ""
    return (
        "<?xml version='1.0' encoding='utf-8'?>"
        "<Eligibility.Response>"
        "<Header><SenderID>DHA-LIC-WP46</SenderID><ReceiverID>INS-1</ReceiverID></Header>"
        f"<CorrelationID>{correlation_id}</CorrelationID>"
        "<EligibilityResponse>"
        "<PayerID>INS-1</PayerID>"
        "<Member><MemberID>MEM-WP46</MemberID>"
        "<EmiratesIDNumber>784-1990-1234567-1</EmiratesIDNumber>"
        "<Status>Eligible</Status></Member>"
        f"{second}"
        "<Network>In-network</Network>"
        "<EffectiveFrom>2026-01-01</EffectiveFrom>"
        "<EffectiveTo>2026-12-31</EffectiveTo>"
        "<Deductible>500.00</Deductible>"
        "<DeductibleRemaining>120.00</DeductibleRemaining>"
        "<ReferralRequired>false</ReferralRequired>"
        "<AuthRequired>true</AuthRequired>"
        "<Benefit><Category>consultation</Category><Covered>true</Covered>"
        "<Copay>50.00</Copay></Benefit>"
        f"{leftover}"
        "</EligibilityResponse>"
        "</Eligibility.Response>"
    ).encode("utf-8")


class EligibilityResponseParserTests(SimpleTestCase):
    def test_xml_benefit_and_member(self):
        parsed = parse_eligibility_response(_response_xml(correlation_id="c-1"))
        self.assertEqual(parsed.correlation_id, "c-1")
        self.assertEqual(len(parsed.members), 1)
        self.assertTrue(parsed.eligible)
        self.assertEqual(parsed.deductible_aed, Decimal("500.00"))
        self.assertEqual(parsed.benefits[0].category, "consultation")
        self.assertIn("PayerRemark", parsed.residual)
        self.assertNotIn("MEM-WP46", repr(parsed))

    def test_json_shape(self):
        parsed = parse_eligibility_response(
            {
                "CorrelationID": "c-json",
                "EligibilityResponse": {
                    "PayerID": "INS-1",
                    "MemberID": "MEM-1",
                    "Eligible": "true",
                    "Network": "Out-of-network",
                },
            }
        )
        self.assertEqual(parsed.correlation_id, "c-json")
        self.assertTrue(parsed.eligible)
        self.assertIn("out", parsed.network.lower())


class EligibilityInboundApplyTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-46 Facility",
            slug="wp46-edch",
            facility_license="DHA-LIC-WP46",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp46@example.com",
            display_name="WP46",
            tenant=self.tenant,
            cognito_sub="sub-wp46",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP46",
            name="Daman",
            license="INS-1",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(tpa_code="TPA-WP46", name="TPA", active=True)
        DictCpt.objects.create(code="99213", description="Office visit")
        from apps.claims.models import Patient

        patient = Patient(tenant=self.tenant, mrn="MRN-WP46")
        patient.set_emirates_id("784-1990-1234567-1")
        patient.set_full_name("Fatima Test")
        patient.save()
        self.patient = patient
        coverage = Coverage(
            tenant=self.tenant, patient=patient, payer=self.payer, tpa=self.tpa
        )
        coverage.set_member_id("MEM-WP46")
        coverage.save()
        self.coverage = coverage
        visit = Visit.objects.create(
            tenant=self.tenant,
            patient=patient,
            facility_id="FAC-1",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            coverage=coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        visit.set_emirates_id("784-1990-1234567-1")
        visit.save()
        self.visit = visit
        self.check = EligibilityCheck.objects.create(
            tenant=self.tenant,
            visit=visit,
            department="OPD",
            outcome=EligibilityOutcome.PENDING,
            status=EligibilityStatus.CHECKING,
            verification_method="edch",
        )
        self.correlation = EdchCorrelation.objects.create(
            tenant_id=self.tenant.id,
            correlation_id="corr-wp46",
            purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
            status=EdchCorrelationStatus.AWAITING_RESPONSE,
            sender_id="DHA-LIC-WP46",
            receiver_id="INS-1",
            payer_id="INS-1",
            eligibility_check=self.check,
            visit=visit,
            service_date=date(2026, 8, 17),
            procedure_code="99213",
        )

    def test_happy_path_maps_benefits_and_four_checks(self):
        result = apply_eligibility_response(
            _response_xml(correlation_id="corr-wp46"),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.outcome, EligibilityOutcome.ELIGIBLE)
        self.assertEqual(result.status, EligibilityStatus.COMPLETED)
        self.assertFalse(result.needs_review)
        self.assertEqual(result.fhir["resourceType"], "CoverageEligibilityResponse")
        self.check.refresh_from_db()
        self.assertEqual(self.check.network_status, NetworkStatus.IN_NETWORK)
        self.assertEqual(self.check.deductible_aed, Decimal("500.00"))
        self.assertIs(self.check.auth_required, True)
        self.assertIs(self.check.referral_required, False)
        self.assertIn("PayerRemark", self.check.uncertain_fields)
        self.assertEqual(self.check.fhir_coverageeligibilityresponse_id, "cer-corr-wp46")
        fhir = self.check.fhir_coverageeligibilityresponse
        self.assertEqual(fhir["resourceType"], "CoverageEligibilityResponse")
        self.assertEqual(fhir["id"], "cer-corr-wp46")
        self.assertEqual(fhir["patient"]["reference"], f"Patient/{self.patient.id}")
        insurance = fhir["insurance"][0]
        self.assertTrue(insurance["inforce"])
        categories = [i["category"]["text"] for i in insurance["item"]]
        self.assertIn("deductible", categories)
        self.assertIn("consultation", categories)
        consult = next(i for i in insurance["item"] if i["category"]["text"] == "consultation")
        self.assertEqual(consult["network"]["text"], "in")
        self.assertTrue(consult["authorizationRequired"])
        copay = next(b for b in consult["benefit"] if b["type"]["text"] == "copay")
        self.assertEqual(copay["allowedMoney"]["currency"], "AED")
        self.assertNotIn("MEM-WP46", str(fhir))
        items = {
            i.check_type: i.result
            for i in EligibilityCheckItem.objects.filter(eligibility_check=self.check)
        }
        self.assertEqual(items[EligibilityCheckType.MEMBERSHIP], EligibilityItemResult.PASS)
        self.assertEqual(
            items[EligibilityCheckType.COVERAGE_VALIDITY], EligibilityItemResult.PASS
        )
        self.assertEqual(
            items[EligibilityCheckType.PROCEDURE_COVERAGE], EligibilityItemResult.PASS
        )
        self.assertEqual(EligibilityBenefit.objects.filter(eligibility_check=self.check).count(), 1)
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.RESPONDED)
        self.assertNotIn("MEM-WP46", repr(result))

    def test_emits_eligibility_response_received_event(self):
        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        from apps.integrations.edch.events import (
            ELIGIBILITY_RESPONSE_RECEIVED,
            edch_domain_event,
        )

        edch_domain_event.connect(_handler)
        try:
            apply_eligibility_response(
                _response_xml(correlation_id="corr-wp46"),
                tenant_id=self.tenant.id,
            )
        finally:
            edch_domain_event.disconnect(_handler)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], ELIGIBILITY_RESPONSE_RECEIVED)
        self.assertEqual(captured[0]["resource"]["type"], "CoverageEligibilityResponse")
        self.assertNotIn("MEM-WP46", str(captured[0]))

    def test_multi_member_routes_to_review(self):
        result = apply_eligibility_response(
            _response_xml(correlation_id="corr-wp46", extra_member=True),
            tenant_id=self.tenant.id,
        )
        self.assertTrue(result.needs_review)
        self.assertEqual(result.outcome, EligibilityOutcome.AMBIGUOUS)
        self.assertEqual(result.status, EligibilityStatus.AMBIGUOUS)
        self.check.refresh_from_db()
        demo = EligibilityCheckItem.objects.get(
            eligibility_check=self.check,
            check_type=EligibilityCheckType.DEMOGRAPHIC_MATCH,
        )
        self.assertEqual(demo.result, EligibilityItemResult.AMBIGUOUS)

    def test_wrong_correlation_does_not_attach(self):
        with self.assertRaises(EdchInboundError):
            apply_eligibility_response(
                _response_xml(correlation_id="unknown-corr"),
                tenant_id=self.tenant.id,
            )
        self.check.refresh_from_db()
        self.assertEqual(self.check.outcome, EligibilityOutcome.PENDING)
        self.assertEqual(EligibilityCheckItem.objects.count(), 0)

    def test_timeout_stays_pending_not_failed(self):
        result = apply_eligibility_timeout(
            tenant_id=self.tenant.id,
            correlation_id="corr-wp46",
        )
        self.assertTrue(result.timeout)
        self.check.refresh_from_db()
        self.assertEqual(self.check.outcome, EligibilityOutcome.PENDING)
        self.assertEqual(self.check.status, EligibilityStatus.CHECKING)
        self.assertNotEqual(self.check.status, EligibilityStatus.FAILED)
        self.assertTrue(any("timeout:504" in x for x in self.check.uncertain_fields))
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.AWAITING_RESPONSE)

    def test_inbound_row_replay_is_idempotent(self):
        inbound = EdchInboundMessage.objects.create(
            tenant_id=self.tenant.id,
            message_id="FILE-46",
            payload_sha256="a" * 64,
            source=EdchInboundSource.POLL,
            purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
            correlation=self.correlation,
            matched_correlation_id="corr-wp46",
            byte_length=10,
            body=_response_xml(correlation_id="corr-wp46").decode("utf-8"),
        )
        first = apply_eligibility_inbound(inbound)
        inbound.refresh_from_db()
        self.assertIsNotNone(inbound.processed_at)
        second = apply_eligibility_inbound(inbound)
        self.assertTrue(second.replayed)
        self.assertEqual(first.eligibility_check_id, second.eligibility_check_id)
        self.assertEqual(second.fhir["resourceType"], "CoverageEligibilityResponse")
        self.assertEqual(second.fhir.get("id"), "cer-corr-wp46")
        self.assertEqual(
            EligibilityBenefit.objects.filter(eligibility_check=self.check).count(), 1
        )

    def test_get_persisted_coverage_eligibility_response(self):
        from rest_framework.test import APIClient

        apply_eligibility_response(
            _response_xml(correlation_id="corr-wp46"),
            tenant_id=self.tenant.id,
        )
        client = APIClient()
        client.force_authenticate(user=self.user)
        url = f"/api/integrations/edch/eligibility/{self.check.id}/response/"
        response = client.get(url)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["resourceType"], "CoverageEligibilityResponse")
        self.assertEqual(body["disposition"], EligibilityOutcome.ELIGIBLE)
        self.assertNotIn("MEM-WP46", str(body))

    def test_get_response_not_found_before_apply(self):
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(user=self.user)
        response = client.get(
            f"/api/integrations/edch/eligibility/{self.check.id}/response/"
        )
        self.assertEqual(response.status_code, 404)

    def test_partial_detail_keeps_uncertain_fields(self):
        xml = (
            b"<Eligibility.Response><CorrelationID>corr-wp46</CorrelationID>"
            b"<EligibilityResponse><PayerID>INS-1</PayerID>"
            b"<MemberID>MEM-WP46</MemberID><Eligible>true</Eligible>"
            b"<FreeTextNote>call payer</FreeTextNote>"
            b"</EligibilityResponse></Eligibility.Response>"
        )
        result = apply_eligibility_response(xml, tenant_id=self.tenant.id)
        self.check.refresh_from_db()
        self.assertEqual(result.outcome, EligibilityOutcome.ELIGIBLE)
        self.assertIn("FreeTextNote", self.check.uncertain_fields)
        self.assertIn("deductible_aed", self.check.uncertain_fields)
        self.assertIn("network_status", self.check.uncertain_fields)

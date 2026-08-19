"""
WP-43 — outbound eligibility enquiry translation + payer routing tests.
"""
from __future__ import annotations

import json
from datetime import date

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Coverage, DictCpt, Payer, Tpa
from apps.common.enums import (
    EligibilityOutcome,
    EligibilityStatus,
    PayerType,
    VisitType,
)
from apps.common.tenancy import set_tenant_context
from apps.eligibility.models import EligibilityCheck
from apps.encounters.models import Encounter, ServiceOrder, Visit
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.credentials import get_credential_provider
from apps.integrations.edch.exceptions import (
    EdchConfigurationError,
    EdchEligibilityError,
    EdchRoutingError,
)
from apps.integrations.edch.models import EdchCorrelation, EdchCorrelationStatus
from apps.integrations.edch.outbound.eligibility import (
    redact_eligibility_payload,
    split_procedure,
    submit_eligibility,
    submit_eligibility_from_fhir,
)
from apps.integrations.edch.routing.payer_router import (
    apply_receiver_overlay,
    resolve_payer_route,
)


class PayerRouterTests(SimpleTestCase):
    def test_direct_insurer_receiver_equals_payer(self):
        payer = Payer(
            payer_code="DAMAN",
            name="Daman",
            license="INS-DAMAN",
            type=PayerType.INSURANCE,
            active=True,
        )
        route = resolve_payer_route(payer, None)
        self.assertEqual(route.payer_id, "INS-DAMAN")
        self.assertEqual(route.receiver_id, "INS-DAMAN")
        self.assertFalse(route.via_tpa)

    def test_tpa_is_receiver_insurer_is_payer(self):
        payer = Payer(
            payer_code="DAMAN",
            name="Daman",
            license="INS-DAMAN",
            type=PayerType.INSURANCE,
            active=True,
        )
        tpa = Tpa(tpa_code="TPA-NEXTCARE", name="Nextcare", active=True)
        route = resolve_payer_route(payer, tpa)
        self.assertEqual(route.payer_id, "INS-DAMAN")
        self.assertEqual(route.receiver_id, "TPA-NEXTCARE")
        self.assertTrue(route.via_tpa)

    def test_falls_back_to_payer_code_when_license_missing(self):
        payer = Payer(
            payer_code="NAS",
            name="NAS",
            license="",
            type=PayerType.INSURANCE,
            active=True,
        )
        route = resolve_payer_route(payer, None)
        self.assertEqual(route.payer_id, "NAS")

    def test_missing_payer_rejected(self):
        with self.assertRaises(EdchRoutingError) as ctx:
            resolve_payer_route(None, None)
        self.assertIn("ECL-VR-003", str(ctx.exception))

    def test_self_pay_unroutable(self):
        payer = Payer(
            payer_code="SELF",
            name="Self",
            license="SELF",
            type=PayerType.SELF_PAY,
            active=True,
        )
        with self.assertRaises(EdchRoutingError):
            resolve_payer_route(payer, None)

    def test_inactive_payer_unroutable(self):
        payer = Payer(
            payer_code="OLD",
            name="Old",
            license="INS-OLD",
            type=PayerType.INSURANCE,
            active=False,
        )
        with self.assertRaises(EdchRoutingError):
            resolve_payer_route(payer, None)

    def test_tpa_same_as_payer_rejected(self):
        payer = Payer(
            payer_code="CONFUSED",
            name="Confused",
            license="SAME-ID",
            type=PayerType.INSURANCE,
            active=True,
        )
        tpa = Tpa(tpa_code="SAME-ID", name="Same", active=True)
        with self.assertRaises(EdchRoutingError) as ctx:
            resolve_payer_route(payer, tpa)
        self.assertIn("ECL-VR-095", str(ctx.exception))

    def test_inactive_tpa_unroutable(self):
        payer = Payer(
            payer_code="DAMAN",
            name="Daman",
            license="INS-DAMAN",
            type=PayerType.INSURANCE,
            active=True,
        )
        tpa = Tpa(tpa_code="TPA-DEAD", name="Dead", active=False)
        with self.assertRaises(EdchRoutingError):
            resolve_payer_route(payer, tpa)

    def test_receiver_overlay_from_credentials(self):
        payer = Payer(
            payer_code="DAMAN-WP43",
            name="Daman",
            license="INS-DAMAN-WP43",
            type=PayerType.INSURANCE,
            active=True,
        )
        tpa = Tpa(tpa_code="TPA-NC-WP43", name="Nextcare", active=True)
        route = resolve_payer_route(payer, tpa)
        overlaid = apply_receiver_overlay(route, "REC-DAMAN-OVERLAY")
        self.assertEqual(overlaid.receiver_id, "REC-DAMAN-OVERLAY")
        self.assertEqual(overlaid.payer_id, "INS-DAMAN-WP43")
        self.assertTrue(overlaid.via_tpa)

    def test_receiver_overlay_rejects_payer_id_on_tpa_route(self):
        payer = Payer(
            payer_code="DAMAN",
            name="Daman",
            license="INS-DAMAN",
            type=PayerType.INSURANCE,
            active=True,
        )
        tpa = Tpa(tpa_code="TPA-1", name="TPA", active=True)
        route = resolve_payer_route(payer, tpa)
        with self.assertRaises(EdchRoutingError):
            apply_receiver_overlay(route, "INS-DAMAN")


class EligibilityDispatchModeSettingsTests(SimpleTestCase):
    @override_settings(
        EDCH_BASE_URL="https://edch.test.local",
        EDCH_ENVIRONMENT="TEST",
        EDCH_ELIGIBILITY_DISPATCH_MODE="batch",
    )
    def test_invalid_dispatch_mode_rejected(self):
        with self.assertRaises(EdchConfigurationError):
            get_edch_settings()


class ProcedureSplitTests(SimpleTestCase):
    def test_splits_em_dash_description(self):
        code, desc = split_procedure("72148 — MRI lumbar spine")
        self.assertEqual(code, "72148")
        self.assertEqual(desc, "MRI lumbar spine")

    def test_empty_rejected(self):
        with self.assertRaises(EdchEligibilityError):
            split_procedure("  ")


class RedactPayloadTests(SimpleTestCase):
    def test_member_id_redacted(self):
        payload = {
            "EligibilityRequest": {"MemberID": "MEM-SECRET", "PayerID": "INS-1"}
        }
        redacted = redact_eligibility_payload(payload)
        self.assertEqual(redacted["EligibilityRequest"]["MemberID"], "***")
        self.assertEqual(redacted["EligibilityRequest"]["PayerID"], "INS-1")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_HEALTH_PATH="",
    EDCH_ELIGIBILITY_DISPATCH_MODE="queued",
)
class EligibilityOutboundTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-43 Facility",
            slug="wp43-edch",
            facility_license="DHA-LIC-WP43-001",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp43@example.com",
            display_name="WP43",
            tenant=self.tenant,
            cognito_sub="sub-wp43",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP43",
            name="Daman",
            license="INS-DAMAN-WP43",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(
            tpa_code="TPA-NC-WP43", name="Nextcare", active=True
        )
        self.cpt = DictCpt.objects.create(
            code="72148", description="MRI lumbar spine"
        )
        self.patient = self._patient()
        self.coverage = self._coverage()
        self.visit = self._visit()
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            clinician_id="DR-1",
            encounter_type="Outpatient",
            start_at=timezone.now(),
        )
        ServiceOrder.objects.create(
            tenant=self.tenant,
            visit=self.visit,
            encounter=self.encounter,
            code=self.cpt,
            description="MRI lumbar spine",
            ordered_by=self.user,
            ordered_at=timezone.now(),
        )
        self.check = EligibilityCheck.objects.create(
            tenant=self.tenant,
            visit=self.visit,
            department="Radiology",
            outcome=EligibilityOutcome.PENDING,
            status=EligibilityStatus.CHECKING,
            verification_method="edch",
        )
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                }
            }
        )

    def _patient(self):
        from apps.claims.models import Patient

        patient = Patient(tenant=self.tenant, mrn="MRN-WP43")
        patient.set_emirates_id("784-1990-1234567-1")
        patient.set_full_name("Fatima Test")
        patient.save()
        return patient

    def _coverage(self) -> Coverage:
        coverage = Coverage(
            tenant=self.tenant,
            patient=self.patient,
            payer=self.payer,
            tpa=self.tpa,
        )
        coverage.set_member_id("MEM-WP43-SECRET")
        coverage.save()
        return coverage

    def _visit(self) -> Visit:
        visit = Visit.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            department="Radiology",
            visit_type=VisitType.WALK_IN,
            coverage=self.coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        visit.set_emirates_id("784-1990-1234567-1")
        visit.save()
        return visit

    def _client(self) -> EdchClient:
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            settings = get_edch_settings()
            return EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )

    def test_happy_path_tpa_routing_and_correlation(self):
        result = submit_eligibility(self.check, client=self._client())
        self.assertEqual(result.sender_id, "DHA-LIC-WP43-001")
        self.assertEqual(result.payer_id, "INS-DAMAN-WP43")
        self.assertEqual(result.receiver_id, "TPA-NC-WP43")
        self.assertTrue(result.via_tpa)
        self.assertEqual(result.procedure_code, "72148")
        self.assertEqual(result.status, EdchCorrelationStatus.QUEUED)
        self.assertTrue(result.queued)
        self.assertNotIn("MEM-WP43-SECRET", repr(result))

        row = EdchCorrelation.objects.get(correlation_id=result.correlation_id)
        self.assertEqual(row.eligibility_check_id, self.check.id)
        self.assertEqual(row.payload["Header"]["SenderID"], "DHA-LIC-WP43-001")
        self.assertEqual(
            row.payload["EligibilityRequest"]["MemberID"], "MEM-WP43-SECRET"
        )
        self.assertEqual(row.payload["CorrelationID"], result.correlation_id)

    def test_idempotent_resubmit_reuses_correlation(self):
        first = submit_eligibility(self.check, client=self._client())
        second = submit_eligibility(self.check, client=self._client())
        self.assertEqual(first.correlation_id, second.correlation_id)
        self.assertEqual(
            EdchCorrelation.objects.filter(eligibility_check=self.check).count(), 1
        )

    def test_missing_procedure_rejected_before_dispatch(self):
        ServiceOrder.objects.filter(visit=self.visit).delete()
        with self.assertRaises(EdchEligibilityError) as ctx:
            submit_eligibility(self.check, client=self._client())
        self.assertIn("procedure", str(ctx.exception).lower())
        self.assertEqual(EdchCorrelation.objects.count(), 0)

    def test_missing_coverage_rejected(self):
        self.visit.coverage = None
        self.visit.save(update_fields=["coverage"])
        with self.assertRaises(EdchEligibilityError):
            submit_eligibility(self.check, client=self._client())

    def test_unroutable_self_pay_rejected(self):
        self.payer.type = PayerType.SELF_PAY
        self.payer.save(update_fields=["type"])
        with self.assertRaises(EdchRoutingError):
            submit_eligibility(self.check, client=self._client())
        self.assertEqual(EdchCorrelation.objects.count(), 0)

    def test_fhir_coverage_eligibility_request(self):
        resource = {
            "resourceType": "CoverageEligibilityRequest",
            "status": "active",
            "purpose": ["validation"],
            "servicedDate": "2026-08-17",
            "item": [
                {
                    "productOrService": {
                        "coding": [
                            {
                                "system": "http://www.ama-assn.org/go/cpt",
                                "code": "99213",
                                "display": "Office visit",
                            }
                        ]
                    }
                }
            ],
            "insurance": [{"coverage": {"reference": f"Coverage/{self.coverage.id}"}}],
        }
        result = submit_eligibility_from_fhir(
            resource, tenant_id=self.tenant.id, client=self._client()
        )
        self.assertEqual(result.procedure_code, "99213")
        self.assertEqual(result.service_date, date(2026, 8, 17))
        self.assertEqual(result.receiver_id, "TPA-NC-WP43")

    def test_lld_receiver_overlay_from_credentials(self):
        creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass",
                    "receiver_ids": {"daman-wp43": "REC-DAMAN-LLD"},
                }
            }
        )
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=creds_json):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            result = submit_eligibility(self.check, client=client)
        self.assertEqual(result.receiver_id, "REC-DAMAN-LLD")
        self.assertEqual(result.payer_id, "INS-DAMAN-WP43")

    def test_realtime_mode_marks_dispatched_and_calls_transport(self):
        sent = []

        class Capture:
            def send_eligibility(self, session, payload):
                sent.append((session.sender_id, payload["CorrelationID"]))

        with override_settings(
            EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json,
            EDCH_ELIGIBILITY_DISPATCH_MODE="realtime",
        ):
            settings = get_edch_settings()
            client = EdchClient(
                edch_settings=settings,
                credential_provider=get_credential_provider(settings),
            )
            result = submit_eligibility(
                self.check, client=client, transport=Capture()
            )
        self.assertEqual(result.status, EdchCorrelationStatus.DISPATCHED)
        self.assertFalse(result.queued)
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][0], "DHA-LIC-WP43-001")


@override_settings(
    EDCH_BASE_URL="https://edch.test.local",
    EDCH_ENVIRONMENT="TEST",
    EDCH_USE_LOCAL_CREDENTIALS=True,
    EDCH_HEALTH_PATH="",
    EDCH_ELIGIBILITY_DISPATCH_MODE="queued",
)
class EligibilityEnquiryApiTests(TestCase):
    def setUp(self):
        from rest_framework.test import APIClient

        self.tenant = Tenant.objects.create(
            name="WP-43 API Facility",
            slug="wp43-api",
            facility_license="DHA-LIC-WP43-API",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp43-api@example.com",
            display_name="WP43 API",
            tenant=self.tenant,
            cognito_sub="sub-wp43-api",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)
        self.payer = Payer.objects.create(
            payer_code="DAMAN-API",
            name="Daman",
            license="INS-DAMAN-API",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(tpa_code="TPA-API", name="Nextcare", active=True)
        self.cpt = DictCpt.objects.create(code="72148", description="MRI lumbar spine")
        from apps.claims.models import Patient

        patient = Patient(tenant=self.tenant, mrn="MRN-API")
        patient.set_emirates_id("784-1990-1234567-2")
        patient.set_full_name("API Test")
        patient.save()
        coverage = Coverage(
            tenant=self.tenant, patient=patient, payer=self.payer, tpa=self.tpa
        )
        coverage.set_member_id("MEM-API-SECRET")
        coverage.save()
        self.coverage = coverage
        visit = Visit.objects.create(
            tenant=self.tenant,
            patient=patient,
            facility_id="FAC-1",
            department="Radiology",
            visit_type=VisitType.WALK_IN,
            coverage=coverage,
            checked_in_at=timezone.now(),
            checked_in_by=self.user,
        )
        visit.set_emirates_id("784-1990-1234567-2")
        visit.save()
        self.visit = visit
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=patient,
            facility_id="FAC-1",
            clinician_id="DR-1",
            encounter_type="Outpatient",
            start_at=timezone.now(),
        )
        ServiceOrder.objects.create(
            tenant=self.tenant,
            visit=visit,
            encounter=self.encounter,
            code=self.cpt,
            description="MRI lumbar spine",
            ordered_by=self.user,
            ordered_at=timezone.now(),
        )
        self.check = EligibilityCheck.objects.create(
            tenant=self.tenant,
            visit=visit,
            department="Radiology",
            outcome=EligibilityOutcome.PENDING,
            status=EligibilityStatus.CHECKING,
            verification_method="edch",
        )
        self.creds_json = json.dumps(
            {
                str(self.tenant.id): {
                    "username": "edch-user",
                    "password": "edch-pass-not-for-logs",
                }
            }
        )

    @override_settings(EDCH_LOCAL_CREDENTIALS_JSON="{}")
    def test_post_returns_202_with_operation_status(self):
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            response = self.client.post(
                "/api/integrations/edch/eligibility/",
                {"eligibilityCheckId": str(self.check.id)},
                format="json",
                HTTP_IDEMPOTENCY_KEY="elig-api-1",
            )
        self.assertEqual(response.status_code, 202)
        body = response.json()
        self.assertIn("operationId", body)
        self.assertEqual(response["Location"], body["statusUrl"])
        status = self.client.get(f"/api/integrations/edch/eligibility/status/{body['operationId']}/")
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["status"], "SUCCEEDED")
        self.assertEqual(EdchCorrelation.objects.filter(eligibility_check=self.check).count(), 1)

    @override_settings(EDCH_LOCAL_CREDENTIALS_JSON="{}")
    def test_idempotency_replays_accepted_response(self):
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            first = self.client.post(
                "/api/integrations/edch/eligibility/",
                {"eligibilityCheckId": str(self.check.id)},
                format="json",
                HTTP_IDEMPOTENCY_KEY="elig-replay",
            )
            replay = self.client.post(
                "/api/integrations/edch/eligibility/",
                {"eligibilityCheckId": str(self.check.id)},
                format="json",
                HTTP_IDEMPOTENCY_KEY="elig-replay",
            )
        self.assertEqual(first.status_code, 202)
        self.assertEqual(replay.status_code, 202)
        self.assertEqual(replay["Idempotency-Replayed"], "true")
        self.assertEqual(
            EdchCorrelation.objects.filter(eligibility_check=self.check).count(), 1
        )

    @override_settings(EDCH_LOCAL_CREDENTIALS_JSON="{}")
    def test_fhir_coverage_eligibility_request_body(self):
        resource = {
            "resourceType": "CoverageEligibilityRequest",
            "status": "active",
            "purpose": ["validation"],
            "servicedDate": "2026-08-17",
            "item": [
                {
                    "productOrService": {
                        "coding": [
                            {
                                "system": "http://www.ama-assn.org/go/cpt",
                                "code": "99213",
                                "display": "Office visit",
                            }
                        ]
                    }
                }
            ],
            "insurance": [
                {"coverage": {"reference": f"Coverage/{self.coverage.id}"}}
            ],
        }
        with override_settings(EDCH_LOCAL_CREDENTIALS_JSON=self.creds_json):
            response = self.client.post(
                "/api/integrations/edch/eligibility/",
                resource,
                format="json",
                HTTP_IDEMPOTENCY_KEY="elig-fhir",
            )
        self.assertEqual(response.status_code, 202)
        status = self.client.get(
            f"/api/integrations/edch/eligibility/status/{response.json()['operationId']}/"
        )
        self.assertEqual(status.json()["status"], "SUCCEEDED")
        self.assertEqual(EdchCorrelation.objects.count(), 1)

    def test_missing_idempotency_key_rejected(self):
        response = self.client.post(
            "/api/integrations/edch/eligibility/",
            {"eligibilityCheckId": str(self.check.id)},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], "VALIDATION_FAILED")

    def test_validation_error_before_queue(self):
        ServiceOrder.objects.filter(visit=self.check.visit).delete()
        response = self.client.post(
            "/api/integrations/edch/eligibility/",
            {"eligibilityCheckId": str(self.check.id)},
            format="json",
            HTTP_IDEMPOTENCY_KEY="elig-bad",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], "VALIDATION_FAILED")
        self.assertEqual(EdchCorrelation.objects.count(), 0)


class EligibilityErrorMappingTests(SimpleTestCase):
    def test_transport_timeout_maps_to_dependency_timeout(self):
        from apps.common.api import ErrorCode
        from apps.integrations.edch.api import map_eligibility_error
        from apps.integrations.edch.exceptions import EdchTransportError

        code, _ = map_eligibility_error(EdchTransportError("upstream timeout"))
        self.assertEqual(code, ErrorCode.DEPENDENCY_TIMEOUT)


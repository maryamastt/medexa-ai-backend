"""WP-47 — inbound Prior.Authorization / ClaimResponse translation tests."""
from __future__ import annotations

from decimal import Decimal

from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import (
    Case,
    CaseStatusHistory,
    Coverage,
    DenialCode,
    DictCpt,
    Patient,
    Payer,
    ServiceLine,
    Tpa,
)
from apps.common.enums import (
    AgentDecisionValue,
    AuthRequirement,
    CaseStatusField,
    DecisionStatus,
    DenialFamily,
    DocumentState,
    EncounterType,
    PayerType,
    RiskLevel,
    SubmissionStatus,
    VisitType,
    WorkflowStep,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.integrations.edch.classification import (
    ACK,
    CLINICAL_DECISION,
    TECHNICAL_REJECT,
    TIMEOUT,
    classify_prior_authorization,
)
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.inbound.claim_response import (
    apply_claim_response,
    apply_claim_response_inbound,
    apply_claim_response_timeout,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
    EdchInboundSource,
)
from apps.integrations.edch.parsers.prior_authorization_response import (
    parse_prior_authorization_response,
)
from apps.preauth.models import AuthorizationRequest, DocumentRequirement


def _auth_xml(
    *,
    correlation_id,
    result="Yes",
    denial_code="",
    activities=None,
    extra="",
    member_id="MEM-WP47-SECRET",
    root="Prior.Authorization",
):
    denial = f"<DenialCode>{denial_code}</DenialCode>" if denial_code else ""
    if activities is None:
        activity_xml = (
            "<Activity><ID>1</ID><Code>99213</Code><Result>Yes</Result>"
            "<Net>150.00</Net><PriorAuthorizationID>PA-47</PriorAuthorizationID>"
            "</Activity>"
        )
    else:
        activity_xml = activities
    return (
        "<?xml version='1.0' encoding='utf-8'?>"
        f"<{root}>"
        "<Header><SenderID>DHA-LIC-WP47</SenderID><ReceiverID>TPA-1</ReceiverID></Header>"
        f"<CorrelationID>{correlation_id}</CorrelationID>"
        "<Authorization>"
        "<ID>AUTH-WP47</ID>"
        "<PayerID>INS-1</PayerID>"
        f"<MemberID>{member_id}</MemberID>"
        f"<Result>{result}</Result>"
        "<End>31/12/2026</End>"
        f"{denial}"
        f"{activity_xml}"
        f"{extra}"
        "</Authorization>"
        f"</{root}>"
    ).encode("utf-8")


class PriorAuthorizationParserTests(SimpleTestCase):
    def test_xml_result_and_activity(self):
        parsed = parse_prior_authorization_response(_auth_xml(correlation_id="c-1"))
        self.assertEqual(parsed.correlation_id, "c-1")
        self.assertEqual(parsed.result, "Yes")
        self.assertEqual(len(parsed.activities), 1)
        self.assertEqual(parsed.activities[0].prior_authorization_id, "PA-47")
        self.assertEqual(classify_prior_authorization(parsed), CLINICAL_DECISION)
        self.assertNotIn("MEM-WP47-SECRET", repr(parsed))

    def test_ack_is_not_clinical(self):
        parsed = parse_prior_authorization_response(
            b"<Ack><CorrelationID>c-ack</CorrelationID><Status>Acknowledged</Status></Ack>"
        )
        self.assertEqual(parsed.correlation_id, "c-ack")
        self.assertEqual(classify_prior_authorization(parsed), ACK)

    def test_technical_error_is_not_clinical(self):
        parsed = parse_prior_authorization_response(
            b"<Prior.Authorization><CorrelationID>c-err</CorrelationID>"
            b"<Error>true</Error>"
            b"<ErrorMessage>ECL-VR-016 Net does not equal sum of activities</ErrorMessage>"
            b"</Prior.Authorization>"
        )
        self.assertEqual(classify_prior_authorization(parsed), TECHNICAL_REJECT)
        self.assertTrue(any("ECL-VR-016" in e for e in parsed.technical_errors))

    def test_timeout_token(self):
        parsed = parse_prior_authorization_response(
            b"<Prior.Authorization><CorrelationID>c-to</CorrelationID>"
            b"<Status>Timeout</Status></Prior.Authorization>"
        )
        self.assertEqual(classify_prior_authorization(parsed), TIMEOUT)


class ClaimResponseApplyTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(
            name="WP-47 Facility",
            slug="wp47-edch",
            facility_license="DHA-LIC-WP47",
        )
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="wp47@example.com",
            display_name="WP47",
            tenant=self.tenant,
            cognito_sub="sub-wp47",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-WP47",
            name="Daman",
            license="INS-1",
            type=PayerType.INSURANCE,
            active=True,
        )
        self.tpa = Tpa.objects.create(tpa_code="TPA-WP47", name="TPA", active=True)
        DenialCode.objects.get_or_create(
            code="AUTH-001",
            defaults={"description": "Authorization denied", "family": DenialFamily.AUTH},
        )
        self.patient = Patient(tenant=self.tenant, mrn="MRN-WP47")
        self.patient.set_emirates_id("784-1990-1234567-1")
        self.patient.set_full_name("Fatima Test")
        self.patient.save()
        self.coverage = Coverage(
            tenant=self.tenant, patient=self.patient, payer=self.payer, tpa=self.tpa
        )
        self.coverage.set_member_id("MEM-WP47-SECRET")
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
            clinician_id="DR-WP47",
            encounter_type=EncounterType.OUTPATIENT,
            start_at=timezone.now(),
        )
        self.encounter.set_presenting_complaint("Sore throat")
        self.encounter.save()
        note = ConsultationNote.objects.create(
            tenant=self.tenant, visit=self.visit, encounter=self.encounter
        )
        self.case = Case.objects.create(
            tenant=self.tenant,
            case_ref="CASE-WP47-1",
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
            workflow_step=WorkflowStep.ELIGIBILITY,
            submission_status=SubmissionStatus.SUBMITTED,
            decision_status=DecisionStatus.PENDING,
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
            clinician_id="DR-WP47",
            requested_amount_aed=Decimal("150.00"),
            auth_required=True,
        )
        self.line2 = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=mri,
            description="MRI lumbar spine",
            quantity=Decimal("1.00"),
            net_aed=Decimal("900.00"),
            clinician_id="DR-WP47",
            requested_amount_aed=Decimal("900.00"),
            auth_required=True,
        )
        self.auth = AuthorizationRequest.objects.create(
            tenant=self.tenant,
            case=self.case,
            requirement=AuthRequirement.REQUIRED,
            submission_status=SubmissionStatus.SUBMITTED,
            payer_decision=DecisionStatus.PENDING,
        )
        self.correlation = EdchCorrelation.objects.create(
            tenant_id=self.tenant.id,
            correlation_id="corr-wp47",
            purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
            status=EdchCorrelationStatus.AWAITING_RESPONSE,
            sender_id="DHA-LIC-WP47",
            receiver_id="TPA-1",
            payer_id="INS-1",
            case=self.case,
            visit=self.visit,
        )

    def test_approved_maps_decision_and_journey(self):
        result = apply_claim_response(
            _auth_xml(correlation_id="corr-wp47"),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.kind, CLINICAL_DECISION)
        self.assertEqual(result.decision, DecisionStatus.APPROVED)
        self.assertEqual(result.fhir["resourceType"], "ClaimResponse")
        self.auth.refresh_from_db()
        self.case.refresh_from_db()
        self.line1.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.APPROVED)
        self.assertEqual(self.auth.fhir_claimresponse_id, "cr-corr-wp47")
        self.assertEqual(self.case.decision_status, DecisionStatus.APPROVED)
        self.assertEqual(self.case.workflow_step, WorkflowStep.PRE_AUTHORIZATION)
        self.assertEqual(self.case.submission_status, SubmissionStatus.ACKNOWLEDGED)
        self.assertEqual(self.line1.auth_decision, DecisionStatus.APPROVED)
        self.assertEqual(self.line1.prior_authorization_id, "PA-47")
        self.assertTrue(
            CaseStatusHistory.objects.filter(
                case=self.case, field_changed=CaseStatusField.DECISION_STATUS
            ).exists()
        )
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.RESPONDED)
        self.assertNotIn("MEM-WP47-SECRET", repr(result))

    def test_emits_preauth_decision_received_event(self):
        captured = []

        def _handler(sender, event, **kwargs):
            captured.append(event)

        from apps.integrations.edch.events import PREAUTH_DECISION_RECEIVED, edch_domain_event

        edch_domain_event.connect(_handler)
        try:
            apply_claim_response(
                _auth_xml(correlation_id="corr-wp47"),
                tenant_id=self.tenant.id,
            )
        finally:
            edch_domain_event.disconnect(_handler)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["eventType"], PREAUTH_DECISION_RECEIVED)
        self.assertEqual(captured[0]["resource"]["type"], "ClaimResponse")
        self.assertEqual(captured[0]["payload"]["decision"], DecisionStatus.APPROVED)
        self.assertNotIn("MEM-WP47-SECRET", str(captured[0]))

    def test_partial_adjudicates_per_item(self):
        activities = (
            "<Activity><ID>1</ID><Code>99213</Code><Result>Yes</Result>"
            "<Net>150.00</Net></Activity>"
            "<Activity><ID>2</ID><Code>72148</Code><Result>No</Result>"
            "<DenialCode>AUTH-001</DenialCode></Activity>"
        )
        result = apply_claim_response(
            _auth_xml(
                correlation_id="corr-wp47", result="Partial", activities=activities
            ),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.decision, DecisionStatus.PARTIALLY_APPROVED)
        self.line1.refresh_from_db()
        self.line2.refresh_from_db()
        self.assertEqual(self.line1.auth_decision, DecisionStatus.APPROVED)
        self.assertEqual(self.line2.auth_decision, DecisionStatus.DENIED)
        self.case.refresh_from_db()
        self.assertEqual(self.case.agent_decision, AgentDecisionValue.PARTIAL)

    def test_denied_requires_valid_dha_code(self):
        result = apply_claim_response(
            _auth_xml(
                correlation_id="corr-wp47",
                result="No",
                denial_code="AUTH-001",
                activities="",
            ),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.decision, DecisionStatus.DENIED)
        self.assertEqual(result.invalid_denial_codes, [])
        self.auth.refresh_from_db()
        self.assertIn(
            {"type": "denial_code", "code": "AUTH-001", "valid": True},
            self.auth.top_factors,
        )

    def test_invalid_denial_code_is_flagged(self):
        result = apply_claim_response(
            _auth_xml(
                correlation_id="corr-wp47",
                result="No",
                denial_code="BOGUS-99",
                activities="",
            ),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.decision, DecisionStatus.DENIED)
        self.assertEqual(result.invalid_denial_codes, ["BOGUS-99"])
        self.auth.refresh_from_db()
        self.assertIn(
            {"type": "invalid_denial_code", "code": "BOGUS-99", "valid": False},
            self.auth.top_factors,
        )

    def test_more_information_required_lists_docs(self):
        result = apply_claim_response(
            _auth_xml(
                correlation_id="corr-wp47",
                result="MoreInformationRequired",
                activities="",
                extra="<RequestedDocument>Operative Report</RequestedDocument>",
            ),
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.decision, DecisionStatus.MORE_INFORMATION_REQUIRED)
        self.auth.refresh_from_db()
        self.assertEqual(self.auth.missing_documents, ["Operative Report"])
        doc = DocumentRequirement.objects.get(authorization_request=self.auth)
        self.assertEqual(doc.label, "Operative Report")
        self.assertEqual(doc.state, DocumentState.REQUESTED)

    def test_ack_does_not_finalize_approved(self):
        result = apply_claim_response(
            b"<Ack><CorrelationID>corr-wp47</CorrelationID>"
            b"<Status>Acknowledged</Status></Ack>",
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.kind, ACK)
        self.auth.refresh_from_db()
        self.case.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.PENDING)
        self.assertEqual(self.auth.submission_status, SubmissionStatus.ACKNOWLEDGED)
        self.assertEqual(self.case.decision_status, DecisionStatus.PENDING)
        self.assertEqual(self.case.workflow_step, WorkflowStep.PRE_AUTHORIZATION)
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.AWAITING_RESPONSE)

    def test_technical_reject_is_not_clinical_denial(self):
        result = apply_claim_response(
            b"<Prior.Authorization><CorrelationID>corr-wp47</CorrelationID>"
            b"<Error>true</Error>"
            b"<ErrorMessage>ECL-VR-016 Net does not equal sum of activities</ErrorMessage>"
            b"</Prior.Authorization>",
            tenant_id=self.tenant.id,
        )
        self.assertEqual(result.kind, TECHNICAL_REJECT)
        self.auth.refresh_from_db()
        self.case.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.PENDING)
        self.assertEqual(self.auth.submission_status, SubmissionStatus.REJECTED)
        self.assertEqual(self.case.decision_status, DecisionStatus.PENDING)
        self.assertEqual(self.case.submission_status, SubmissionStatus.REJECTED)
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.FAILED)
        self.assertEqual(self.correlation.failure_reason, "technical_reject")

    def test_wrong_correlation_does_not_attach(self):
        with self.assertRaises(EdchInboundError):
            apply_claim_response(
                _auth_xml(correlation_id="unknown-corr"),
                tenant_id=self.tenant.id,
            )
        self.auth.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.PENDING)

    def test_timeout_stays_pending_not_denied(self):
        result = apply_claim_response_timeout(
            tenant_id=self.tenant.id, correlation_id="corr-wp47"
        )
        self.assertTrue(result.timeout)
        self.auth.refresh_from_db()
        self.case.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.PENDING)
        self.assertEqual(self.case.decision_status, DecisionStatus.PENDING)
        self.assertNotEqual(self.auth.payer_decision, DecisionStatus.DENIED)
        self.assertTrue(
            any(f.get("type") == "timeout" for f in self.auth.top_factors)
        )
        self.correlation.refresh_from_db()
        self.assertEqual(self.correlation.status, EdchCorrelationStatus.AWAITING_RESPONSE)

    def test_inbound_row_replay_is_idempotent(self):
        inbound = EdchInboundMessage.objects.create(
            tenant_id=self.tenant.id,
            message_id="FILE-47",
            payload_sha256="b" * 64,
            source=EdchInboundSource.POLL,
            purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
            correlation=self.correlation,
            matched_correlation_id="corr-wp47",
            byte_length=10,
            body=_auth_xml(correlation_id="corr-wp47").decode("utf-8"),
        )
        first = apply_claim_response_inbound(inbound)
        inbound.refresh_from_db()
        self.assertIsNotNone(inbound.processed_at)
        second = apply_claim_response_inbound(inbound)
        self.assertTrue(second.replayed)
        self.assertEqual(first.authorization_request_id, second.authorization_request_id)
        self.auth.refresh_from_db()
        self.assertEqual(self.auth.payer_decision, DecisionStatus.APPROVED)

"""
WP-44 — outbound Prior.Request from canonical Case + AuthorizationRequest.

Maps WP-35 Claim (use=preauthorization) → Prior.Request XML, gates ECL-VR-187..191
(WP-52) and PDF attachments (ECL-VR-001), signs on dispatch (WP-50), and
queues/uploads via WP-49 correlation. Journey XML is stored on the correlation.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.claim_submission.models import EclaimPayload
from apps.claims.models import Case
from apps.common.enums import AuthRequirement, EclaimTransactionType, SubmissionStatus
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.brvr.gate import require_brvr_pass
from apps.integrations.edch.events import PREAUTH_REQUESTED, emit_edch_event
from apps.integrations.edch.exceptions import (
    EdchClaimSubmissionError,
    EdchTransportError,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
)
from apps.integrations.edch.outbound.claim_submission import (
    _load_case,
    _obs_from_activity,
    _presenting_complaint_obs,
)
from apps.integrations.edch.routing.payer_router import apply_receiver_overlay, resolve_payer_route
from apps.integrations.edch.sender import resolve_sender_id
from apps.integrations.edch.transport.soap_client import TransportAck, upload_transaction
from apps.integrations.edch.xml.amount_rules import money
from apps.integrations.edch.xml.prior_request_builder import PriorRequestXml, build_prior_request_xml
from apps.preauth.models import AuthorizationRequest

logger = logging.getLogger(__name__)

_IN_FLIGHT = (
    EdchCorrelationStatus.QUEUED,
    EdchCorrelationStatus.DISPATCHED,
    EdchCorrelationStatus.AWAITING_RESPONSE,
)


@dataclass(slots=True)
class PriorRequestDispatchResult:
    correlation_id: str
    sender_id: str
    receiver_id: str
    payer_id: str
    status: str
    authorization_id: str
    queued: bool
    via_tpa: bool = False
    signed: bool = False
    eclaim_payload_id: str | None = None
    payload: dict[str, Any] = field(default_factory=dict, repr=False)
    xml_bytes: bytes = field(default=b"", repr=False)

    def __repr__(self) -> str:
        return (
            f"PriorRequestDispatchResult(correlation_id={self.correlation_id!r}, "
            f"authorization_id={self.authorization_id!r}, status={self.status!r}, "
            f"queued={self.queued}, signed={self.signed})"
        )


def generate_prior_request(
    case: Case,
    *,
    client: EdchClient | None = None,
    auth: AuthorizationRequest | None = None,
    persist: bool = True,
    dispatch: bool = False,
) -> PriorRequestDispatchResult:
    """
    Render Prior.Request XML for ``case`` and optionally queue/dispatch it.

    Reuses an in-flight Prior.Request correlation for the same case.
    """
    case = _load_case(case)
    auth = auth or AuthorizationRequest.objects.filter(case=case).first()
    if auth is None:
        auth = AuthorizationRequest.objects.create(
            tenant_id=case.tenant_id,
            case=case,
            requirement=AuthRequirement.REQUIRED,
            submission_status=SubmissionStatus.NOT_READY,
        )

    existing = (
        EdchCorrelation.objects.filter(
            tenant_id=case.tenant_id,
            case=case,
            purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
            status__in=_IN_FLIGHT,
        )
        .order_by("-created_at")
        .first()
    )
    if existing is not None:
        return _result_from_row(existing)

    if case.encounter_id is None:
        raise EdchClaimSubmissionError(
            "Prior.Request requires one Encounter (coded encounter missing)."
        )

    member_id = (case.coverage.get_member_id() or "").strip() if case.coverage_id else ""
    emirates_id = (case.patient.get_emirates_id() or "").strip() if case.patient_id else ""
    if not member_id:
        raise EdchClaimSubmissionError("Prior.Request requires MemberID.")
    if not emirates_id:
        raise EdchClaimSubmissionError("Prior.Request requires EmiratesIDNumber.")

    diagnoses = [
        {"type": d.type, "code": d.code_id}
        for d in case.diagnoses.order_by("ordinal")
    ]
    lines = list(case.service_lines.order_by("created_at", "id"))
    if not lines:
        raise EdchClaimSubmissionError(
            "Prior.Request requires at least one Activity (ECL-VR-189).",
            ecl_vr_id="ECL-VR-189",
        )

    encounter = case.encounter
    ordering_clinician = (encounter.clinician_id or lines[0].clinician_id or "").strip()
    activities: list[dict[str, Any]] = []
    for index, line in enumerate(lines):
        observations = [_observation_for_prior(o) for o in line.observations.all()]
        if index == 0:
            complaint = _presenting_complaint_obs(case)
            if complaint:
                observations.insert(0, complaint)
        activities.append(
            {
                "id": line.activity_id or str(index + 1),
                "start": encounter.start_at,
                "code": line.code_id,
                "quantity": line.quantity,
                "net": line.net_aed,
                "clinician": line.clinician_id or ordering_clinician,
                "observations": observations,
            }
        )

    activity_nets = [money(a["net"]) for a in activities]
    auth_net = money(sum(activity_nets, Decimal("0.00")))
    patient_share = Decimal("0.00")
    gross = money(auth_net + patient_share)

    settings = client.settings if client is not None else get_edch_settings()
    disposition = settings.disposition_flag
    sender_id = resolve_sender_id(case.tenant_id)
    session = None
    if client is not None:
        session = client.get_session(case.tenant_id)
        sender_id = session.sender_id
        if settings.environment == "TEST":
            disposition = session.environment

    route = resolve_payer_route(case.payer, case.coverage.tpa if case.coverage_id else None)
    creds = getattr(session, "credentials", None) if session is not None else None
    if creds is not None and hasattr(creds, "receiver_id_for") and case.payer_id:
        route = apply_receiver_overlay(route, creds.receiver_id_for(case.payer.payer_code))
    authorization_id = case.case_ref
    rendered = build_prior_request_xml(
        sender_id=sender_id,
        receiver_id=route.receiver_id,
        payer_id=route.payer_id,
        provider_id=sender_id,
        authorization_id=authorization_id,
        member_id=member_id,
        emirates_id=emirates_id,
        disposition_flag=disposition,
        transaction_date=timezone.localdate(),
        encounter_type=encounter.encounter_type,
        encounter_start=encounter.start_at,
        encounter_end=encounter.end_at,
        facility_id=encounter.facility_id or sender_id,
        ordering_clinician=ordering_clinician,
        diagnoses=diagnoses,
        activities=activities,
        gross=gross,
        patient_share=patient_share,
        net=auth_net,
    )

    brvr = require_brvr_pass(
        rendered.xml_bytes, transaction_type=EclaimTransactionType.PRIOR_REQUEST
    )
    xml_bytes = rendered.xml_bytes
    signature_ref = None
    signed = False

    correlation_id = str(uuid.uuid4())
    payload_id = None
    ack: TransportAck | None = None
    queued = not dispatch
    eclaim_row = None

    if persist:
        submission = case.claim_submissions.order_by("-created_at").first()
        if submission is not None:
            eclaim_row = _persist_payload(
                case, rendered, submission, route_payer=route.payer_id
            )
            payload_id = str(eclaim_row.id)

    if dispatch:
        if session is None:
            session = (client or EdchClient()).get_session(case.tenant_id)
        from apps.integrations.edch.signing.pki import sign_xml

        signed_xml = sign_xml(
            xml_bytes, tenant_id=case.tenant_id, eclaim_payload=eclaim_row
        )
        xml_bytes = signed_xml.xml_bytes
        signature_ref = signed_xml.signature_ref
        signed = signed_xml.signed_by == "medexa" or bool(signature_ref)
        ack = upload_transaction(session, xml_bytes)
        if not ack.ok:
            raise EdchTransportError(
                f"EDCH Prior.Request upload failed ({ack.error_code or 'unknown'})."
            )
        queued = False

    if queued:
        status = EdchCorrelationStatus.QUEUED
    elif isinstance(ack, TransportAck) and ack.ok:
        status = EdchCorrelationStatus.AWAITING_RESPONSE
    else:
        status = EdchCorrelationStatus.DISPATCHED

    journey_payload = {
        "authorization_id": authorization_id,
        "xml": xml_bytes.decode("utf-8"),
        "signed": signed,
        "signature_ref": signature_ref,
        "brvr_passed": brvr.passed,
    }

    with transaction.atomic():
        row = EdchCorrelation.objects.create(
            tenant_id=case.tenant_id,
            correlation_id=correlation_id,
            purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
            status=status,
            sender_id=sender_id,
            receiver_id=route.receiver_id,
            payer_id=route.payer_id,
            via_tpa=route.via_tpa,
            case=case,
            visit=case.visit,
            payload=journey_payload,
            dispatched_at=None if queued else timezone.now(),
            ack_transaction_id=getattr(ack, "transaction_id", None),
            transport_operation=getattr(ack, "operation", None),
        )
        if auth.submission_status != SubmissionStatus.SUBMITTED:
            auth.submission_status = SubmissionStatus.SUBMITTED
            auth.save(update_fields=["submission_status", "updated_at"])

    logger.info(
        "EDCH Prior.Request prepared",
        extra={
            "correlation_id": correlation_id,
            "tenant_id": str(case.tenant_id),
            "case_id": str(case.id),
            "authorization_id": authorization_id,
            "status": status,
            "queued": queued,
            "signed": signed,
            "brvr_passed": brvr.passed,
        },
    )
    emit_edch_event(
        PREAUTH_REQUESTED,
        tenant_id=str(case.tenant_id),
        correlation_id=correlation_id,
        resource_type="Prior.Request",
        resource_id=str(auth.id),
        payload={
            "caseId": str(case.id),
            "authorizationId": authorization_id,
            "queued": queued,
            "signed": signed,
        },
    )
    return PriorRequestDispatchResult(
        correlation_id=correlation_id,
        sender_id=sender_id,
        receiver_id=route.receiver_id,
        payer_id=route.payer_id,
        status=status,
        authorization_id=authorization_id,
        queued=queued,
        via_tpa=route.via_tpa,
        signed=signed,
        eclaim_payload_id=payload_id,
        payload=row.payload or {},
        xml_bytes=xml_bytes,
    )


def submit_prior_request(
    case: Case | UUID | str,
    *,
    client: EdchClient | None = None,
    dispatch: bool = False,
) -> PriorRequestDispatchResult:
    """WP-44 entry — render (+ optional dispatch) a Prior.Request for a case."""
    if not isinstance(case, Case):
        case = Case.objects.get(pk=case)
    set_tenant_context(case.tenant_id)
    return generate_prior_request(case, client=client, dispatch=dispatch)


def _observation_for_prior(obs) -> dict[str, str]:
    """Map activity observations; File attachments must be PDF (ECL-VR-001)."""
    key = (getattr(obs, "file_s3_key", None) or "").strip()
    obs_type = (obs.obs_type or "").strip()
    if key or obs_type.lower() == "file":
        name = key.rsplit("/", 1)[-1] if key else (obs.value or "").strip()
        if not name.lower().endswith(".pdf"):
            raise EdchClaimSubmissionError(
                "Attachments must be PDF (ECL-VR-001).",
                ecl_vr_id="ECL-VR-001",
            )
        return {
            "type": "File",
            "code": str(obs.code_id or "File"),
            "value": name,
            "value_type": "File",
        }
    return _obs_from_activity(obs)


def _persist_payload(
    case: Case,
    rendered: PriorRequestXml,
    submission,
    *,
    route_payer: str,
) -> EclaimPayload:
    key = f"edch/unsigned/prior-request/{case.tenant_id}/{rendered.authorization_id}.xml"
    return EclaimPayload.objects.create(
        tenant_id=case.tenant_id,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.PRIOR_REQUEST,
        sender_id=rendered.sender_id,
        receiver_id=rendered.receiver_id,
        payer_id=route_payer,
        xml_s3_key=key,
        signature_ref=None,
    )


def _result_from_row(row: EdchCorrelation) -> PriorRequestDispatchResult:
    payload = row.payload or {}
    return PriorRequestDispatchResult(
        correlation_id=row.correlation_id,
        sender_id=row.sender_id,
        receiver_id=row.receiver_id,
        payer_id=row.payer_id,
        status=row.status,
        authorization_id=str(payload.get("authorization_id") or row.case.case_ref if row.case_id else ""),
        queued=row.status == EdchCorrelationStatus.QUEUED,
        via_tpa=row.via_tpa,
        signed=bool(payload.get("signed")),
        payload=payload,
        xml_bytes=(payload.get("xml") or "").encode("utf-8"),
    )

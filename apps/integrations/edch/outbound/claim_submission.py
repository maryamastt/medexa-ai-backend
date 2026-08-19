"""
WP-45 — outbound Claim.Submission XML from the canonical Case (WP-35).

Maps Case + Coverage + Encounter + Diagnosis[] + ServiceLine[] +
ActivityObservation[] to DHPO Claim.Submission XML. Gates BRVR (WP-52) before
WP-50 signing and WP-49 transmit. Journey XML lives on the correlation.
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

from apps.claim_submission.models import ClaimSubmission, EclaimPayload
from apps.claims.models import Case
from apps.common.enums import ClaimSubmissionStatus, EclaimTransactionType
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.brvr.gate import require_brvr_pass
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.events import CLAIM_SUBMITTED, emit_edch_event
from apps.integrations.edch.exceptions import (
    EdchClaimSubmissionError,
    EdchTransportError,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
)
from apps.integrations.edch.routing.payer_router import apply_receiver_overlay, resolve_payer_route
from apps.integrations.edch.sender import resolve_sender_id
from apps.integrations.edch.transport.soap_client import TransportAck, upload_transaction
from apps.integrations.edch.xml.amount_rules import money
from apps.integrations.edch.xml.claim_submission_builder import (
    ClaimSubmissionXml,
    assert_claim_submission_xsd,
    build_claim_submission_xml,
)

logger = logging.getLogger(__name__)

_BPS_CODES = frozenset({"BPS", "BP-S", "SYSTOLIC"})
_BPD_CODES = frozenset({"BPD", "BP-D", "DIASTOLIC"})
_IN_FLIGHT = (
    EdchCorrelationStatus.QUEUED,
    EdchCorrelationStatus.DISPATCHED,
    EdchCorrelationStatus.AWAITING_RESPONSE,
)


@dataclass(slots=True)
class ClaimSubmissionRenderResult:
    xml: ClaimSubmissionXml
    eclaim_payload_id: str | None = None
    correlation_id: str | None = None
    queued: bool = True
    signed: bool = False
    status: str = ""
    sender_id: str = ""
    receiver_id: str = ""
    payer_id: str = ""
    payload: dict[str, Any] = field(default_factory=dict, repr=False)

    @property
    def xml_bytes(self) -> bytes:
        return self.xml.xml_bytes

    def __repr__(self) -> str:
        return (
            f"ClaimSubmissionRenderResult(claim_id={self.xml.claim_id!r}, "
            f"sender_id={self.xml.sender_id!r}, bytes={len(self.xml.xml_bytes)}, "
            f"eclaim_payload_id={self.eclaim_payload_id!r}, queued={self.queued}, "
            f"signed={self.signed})"
        )


def _load_case(case: Case) -> Case:
    return (
        Case.objects.select_related(
            "tenant",
            "patient",
            "coverage",
            "coverage__payer",
            "coverage__tpa",
            "payer",
            "encounter",
        )
        .prefetch_related(
            "diagnoses",
            "service_lines__observations",
            "service_lines__code",
            "diagnoses__code",
        )
        .get(pk=case.pk)
    )


def _presenting_complaint_obs(case: Case) -> dict[str, str] | None:
    encounter = case.encounter
    if encounter is None:
        return None
    text = (encounter.get_presenting_complaint() or "").strip()
    if not text:
        return None
    return {
        "type": "Text",
        "code": "PresentingComplaint",
        "value": text,
        "value_type": "String",
    }


def _obs_from_activity(obs) -> dict[str, str]:
    key = (getattr(obs, "file_s3_key", None) or "").strip()
    obs_type = (obs.obs_type or "Text").strip() or "Text"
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
    code = str(obs.code_id or "").strip().upper()
    if code in _BPS_CODES:
        code = "BPS"
    elif code in _BPD_CODES:
        code = "BPD"
    return {
        "type": obs_type,
        "code": code or str(obs.code_id or ""),
        "value": obs.value or "",
        "value_type": obs.value_type or "String",
    }


def generate_claim_submission(
    case: Case,
    *,
    client: EdchClient | None = None,
    submission: ClaimSubmission | None = None,
    persist: bool = True,
) -> ClaimSubmissionRenderResult:
    """
    Render Claim.Submission XML for ``case``.

    If ``submission`` is given (or the latest ClaimSubmission on the case)
    and ``persist`` is True, an ``EclaimPayload`` row is stored with a logical
    xml key (S3 upload is not WP-45).
    """
    case = _load_case(case)
    if case.encounter_id is None:
        raise EdchClaimSubmissionError(
            "Claim.Submission requires one Encounter (coded encounter missing)."
        )

    member_id = (case.coverage.get_member_id() or "").strip() if case.coverage_id else ""
    emirates_id = (case.patient.get_emirates_id() or "").strip() if case.patient_id else ""

    diagnoses = [
        {
            "type": d.type,
            "code": d.code_id,
        }
        for d in case.diagnoses.order_by("ordinal")
    ]
    lines = list(case.service_lines.order_by("created_at", "id"))
    if not lines:
        raise EdchClaimSubmissionError(
            "Claim.Submission requires at least one Activity (ECL-VR-040).",
            ecl_vr_id="ECL-VR-040",
        )

    encounter = case.encounter
    activities: list[dict[str, Any]] = []
    for index, line in enumerate(lines):
        observations = [_obs_from_activity(o) for o in line.observations.all()]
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
                "clinician": line.clinician_id or encounter.clinician_id,
                "observations": observations,
            }
        )

    activity_nets = [money(a["net"]) for a in activities]
    claim_net = money(sum(activity_nets, Decimal("0.00")))

    if submission is None:
        submission = (
            ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()
        )

    if submission is not None:
        patient_share = money(submission.patient_share_aed)
        gross = money(submission.gross_aed)
        tpa = submission.tpa if submission.tpa_id else case.coverage.tpa
        payer = submission.payer
    else:
        patient_share = Decimal("0.00")
        gross = money(claim_net + patient_share)
        tpa = case.coverage.tpa if case.coverage_id else None
        payer = case.payer

    settings = (client.settings if client is not None else get_edch_settings())
    disposition = settings.disposition_flag
    if submission is not None and (submission.disposition_flag or "").strip():
        # Environment config wins so non-prod never emits PRODUCTION (ECL-VR-018).
        if settings.environment == "TEST":
            disposition = "TEST"
        else:
            disposition = submission.disposition_flag.strip().upper()

    sender_id = resolve_sender_id(case.tenant_id)
    session = None
    if client is not None:
        session = client.get_session(case.tenant_id)
        sender_id = session.sender_id
        disposition = session.environment

    route = resolve_payer_route(payer, tpa)
    creds = getattr(session, "credentials", None) if session is not None else None
    if creds is not None and hasattr(creds, "receiver_id_for") and payer is not None:
        route = apply_receiver_overlay(route, creds.receiver_id_for(payer.payer_code))
    rendered = build_claim_submission_xml(
        sender_id=sender_id,
        receiver_id=route.receiver_id,
        payer_id=route.payer_id,
        provider_id=sender_id,
        claim_id=case.case_ref,
        member_id=member_id,
        emirates_id=emirates_id,
        disposition_flag=disposition,
        transaction_date=timezone.localdate(),
        encounter_type=encounter.encounter_type,
        encounter_start=encounter.start_at,
        encounter_end=encounter.end_at,
        facility_id=encounter.facility_id or sender_id,
        diagnoses=diagnoses,
        activities=activities,
        gross=gross,
        patient_share=patient_share,
        net=claim_net,
    )
    assert_claim_submission_xsd(rendered.xml_bytes)
    require_brvr_pass(
        rendered.xml_bytes,
        transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
        submission=submission,
    )

    payload_id = None
    if persist and submission is not None:
        payload_id = str(
            _persist_payload(submission, rendered, route_payer=route.payer_id).id
        )

    logger.info(
        "Claim.Submission XML generated",
        extra={
            "claim_id": rendered.claim_id,
            "tenant_id": str(case.tenant_id),
            "sender_id": rendered.sender_id,
            "receiver_id": rendered.receiver_id,
            "payer_id": rendered.payer_id,
            "bytes": len(rendered.xml_bytes),
            "activities": rendered.activity_count,
        },
    )
    return ClaimSubmissionRenderResult(
        xml=rendered,
        eclaim_payload_id=payload_id,
        sender_id=rendered.sender_id,
        receiver_id=rendered.receiver_id,
        payer_id=rendered.payer_id,
    )


def _persist_payload(
    submission: ClaimSubmission,
    rendered: ClaimSubmissionXml,
    *,
    route_payer: str,
) -> EclaimPayload:
    key = f"edch/unsigned/claim-submission/{submission.tenant_id}/{rendered.claim_id}.xml"
    return EclaimPayload.objects.create(
        tenant_id=submission.tenant_id,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
        sender_id=rendered.sender_id,
        receiver_id=rendered.receiver_id,
        payer_id=route_payer,
        xml_s3_key=key,
        signature_ref=None,
    )


def submit_claim_submission(
    case: Case | UUID | str,
    *,
    client: EdchClient | None = None,
    submission: ClaimSubmission | None = None,
    dispatch: bool = False,
) -> ClaimSubmissionRenderResult:
    """WP-45 entry — BRVR → persist → correlate → optional sign/upload."""
    if not isinstance(case, Case):
        case = Case.objects.get(pk=case)
    set_tenant_context(case.tenant_id)
    case = _load_case(case)

    existing = (
        EdchCorrelation.objects.filter(
            tenant_id=case.tenant_id,
            case=case,
            purpose=EdchCorrelationPurpose.CLAIM_SUBMISSION,
            status__in=_IN_FLIGHT,
        )
        .order_by("-created_at")
        .first()
    )
    if existing is not None:
        return _result_from_row(existing, case)

    submission = submission or (
        ClaimSubmission.objects.filter(case=case).order_by("-created_at").first()
    )
    if submission is None:
        net = money(
            sum((ln.net_aed or Decimal("0") for ln in case.service_lines.all()), Decimal("0"))
        )
        submission = ClaimSubmission.objects.create(
            tenant_id=case.tenant_id,
            case=case,
            claim_id=case.case_ref,
            payer=case.payer,
            tpa=case.coverage.tpa if case.coverage_id else None,
            gross_aed=net,
            net_aed=net,
            status=ClaimSubmissionStatus.SCRUBBING,
            disposition_flag=get_edch_settings().disposition_flag,
        )

    rendered = generate_claim_submission(
        case, client=client, submission=submission, persist=True
    )
    xml_bytes = rendered.xml_bytes
    signature_ref = None
    signed = False
    ack: TransportAck | None = None
    queued = not dispatch
    eclaim_row = None
    if rendered.eclaim_payload_id:
        eclaim_row = EclaimPayload.objects.filter(pk=rendered.eclaim_payload_id).first()

    if dispatch:
        session = (client or EdchClient()).get_session(case.tenant_id)
        from apps.integrations.edch.signing.pki import sign_xml

        signed_xml = sign_xml(
            xml_bytes, tenant_id=case.tenant_id, eclaim_payload=eclaim_row
        )
        xml_bytes = signed_xml.xml_bytes
        signature_ref = signed_xml.signature_ref
        signed = bool(signature_ref)
        if eclaim_row is not None:
            eclaim_row.xml_s3_key = (
                f"edch/signed/claim-submission/{case.tenant_id}/{rendered.xml.claim_id}.xml"
            )
            eclaim_row.signature_ref = signature_ref
            eclaim_row.save(update_fields=["xml_s3_key", "signature_ref", "updated_at"])
        ack = upload_transaction(session, xml_bytes)
        if not ack.ok:
            raise EdchTransportError(
                f"EDCH Claim.Submission upload failed ({ack.error_code or 'unknown'})."
            )
        queued = False

    if queued:
        status = EdchCorrelationStatus.QUEUED
        submission_status = ClaimSubmissionStatus.SUBMITTED
    elif isinstance(ack, TransportAck) and ack.ok:
        status = EdchCorrelationStatus.AWAITING_RESPONSE
        submission_status = ClaimSubmissionStatus.ACKNOWLEDGED
    else:
        status = EdchCorrelationStatus.DISPATCHED
        submission_status = ClaimSubmissionStatus.SUBMITTED

    correlation_id = str(uuid.uuid4())
    journey = {
        "claim_id": rendered.xml.claim_id,
        "xml": xml_bytes.decode("utf-8"),
        "signed": signed,
        "signature_ref": signature_ref,
        "brvr_passed": True,
    }
    with transaction.atomic():
        row = EdchCorrelation.objects.create(
            tenant_id=case.tenant_id,
            correlation_id=correlation_id,
            purpose=EdchCorrelationPurpose.CLAIM_SUBMISSION,
            status=status,
            sender_id=rendered.xml.sender_id,
            receiver_id=rendered.xml.receiver_id,
            payer_id=rendered.xml.payer_id,
            via_tpa=rendered.xml.receiver_id != rendered.xml.payer_id,
            case=case,
            visit=case.visit,
            payload=journey,
            dispatched_at=None if queued else timezone.now(),
            ack_transaction_id=getattr(ack, "transaction_id", None),
            transport_operation=getattr(ack, "operation", None),
        )
        now = timezone.now()
        submission.status = submission_status
        fields = ["status", "updated_at"]
        if not queued:
            submission.submitted_at = now
            submission.acknowledged_at = now
            fields.extend(["submitted_at", "acknowledged_at"])
        elif submission.submitted_at is None:
            submission.submitted_at = now
            fields.append("submitted_at")
        submission.save(update_fields=fields)

    logger.info(
        "EDCH Claim.Submission prepared",
        extra={
            "correlation_id": correlation_id,
            "tenant_id": str(case.tenant_id),
            "case_id": str(case.id),
            "claim_id": rendered.xml.claim_id,
            "status": status,
            "queued": queued,
            "signed": signed,
        },
    )
    emit_edch_event(
        CLAIM_SUBMITTED,
        tenant_id=str(case.tenant_id),
        correlation_id=correlation_id,
        resource_type="Claim.Submission",
        resource_id=str(submission.id),
        payload={
            "caseId": str(case.id),
            "claimId": rendered.xml.claim_id,
            "queued": queued,
            "signed": signed,
        },
    )
    rendered.correlation_id = correlation_id
    rendered.queued = queued
    rendered.signed = signed
    rendered.status = status
    rendered.payload = row.payload or {}
    if signed:
        rendered.xml = ClaimSubmissionXml(
            xml_bytes=xml_bytes,
            sender_id=rendered.xml.sender_id,
            receiver_id=rendered.xml.receiver_id,
            payer_id=rendered.xml.payer_id,
            claim_id=rendered.xml.claim_id,
            disposition_flag=rendered.xml.disposition_flag,
            record_count=rendered.xml.record_count,
            principal_count=rendered.xml.principal_count,
            activity_count=rendered.xml.activity_count,
        )
    return rendered


def _result_from_row(row: EdchCorrelation, case: Case) -> ClaimSubmissionRenderResult:
    from apps.integrations.edch.xml.claim_submission_builder import ClaimSubmissionXml as Xml

    payload = row.payload or {}
    xml_bytes = (payload.get("xml") or "").encode("utf-8")
    xml = Xml(
        xml_bytes=xml_bytes,
        sender_id=row.sender_id,
        receiver_id=row.receiver_id,
        payer_id=row.payer_id,
        claim_id=str(payload.get("claim_id") or (case.case_ref if case else "")),
        disposition_flag="",
        record_count=1,
        principal_count=0,
        activity_count=0,
    )
    return ClaimSubmissionRenderResult(
        xml=xml,
        correlation_id=row.correlation_id,
        queued=row.status == EdchCorrelationStatus.QUEUED,
        signed=bool(payload.get("signed")),
        status=row.status,
        sender_id=row.sender_id,
        receiver_id=row.receiver_id,
        payer_id=row.payer_id,
        payload=payload,
    )


def generate_claim_submission_for_id(
    case_id: str | UUID,
    **kwargs,
) -> ClaimSubmissionRenderResult:
    case = Case.objects.get(pk=case_id)
    return generate_claim_submission(case, **kwargs)

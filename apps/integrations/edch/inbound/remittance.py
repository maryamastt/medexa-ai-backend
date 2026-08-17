"""
WP-48 — inbound Remittance.Advice → remittance / remit_line (PaymentReconciliation).

De-duplicates on transaction_reference + claim before ingest. Persists inbound
``eclaim_payload`` metadata and emits ``remittance.received``. Never logs MemberID.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.claim_submission.models import ClaimSubmission, EclaimPayload
from apps.claims.models import Case
from apps.common.enums import EclaimTransactionType
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.events import REMITTANCE_RECEIVED, emit_edch_event
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.mappers.to_payment_reconciliation import (
    EraIngestPayload,
    era_payload_to_dict,
    to_era_ingest_payloads,
)
from apps.integrations.edch.models import EdchInboundMessage
from apps.integrations.edch.parsers.remittance_advice import parse_remittance_advice
from apps.reconciliation.models import Remittance
from apps.reconciliation.services import DuplicateRemittance, ingest_remittance, run_reconciliation

logger = logging.getLogger(__name__)

_REMITTANCE_PURPOSES = frozenset({"Remittance.Advice", "RemittanceAdvice"})


@dataclass(slots=True)
class RemittanceApplyResult:
    remittance_ids: list[str]
    payment_references: list[str]
    transaction_reference: str | None
    duplicate: bool
    claim_count: int
    invalid_denial_codes: list[str] = field(default_factory=list)
    eclaim_payload_ids: list[str] = field(default_factory=list)
    replayed: bool = False

    def __repr__(self) -> str:
        return (
            f"RemittanceApplyResult(remittance_ids={len(self.remittance_ids)}, "
            f"transaction_reference={self.transaction_reference!r}, "
            f"duplicate={self.duplicate}, claim_count={self.claim_count}, "
            f"invalid_denial_codes={self.invalid_denial_codes!r}, "
            f"replayed={self.replayed})"
        )


def _resolve_submission(tenant_key: str, claim_ref: str) -> ClaimSubmission | None:
    submission = ClaimSubmission.objects.filter(
        tenant_id=tenant_key, claim_id=claim_ref
    ).first()
    if submission is not None:
        return submission
    case = Case.objects.filter(tenant_id=tenant_key, case_ref=claim_ref).first()
    if case is None:
        return None
    return ClaimSubmission.objects.filter(tenant_id=tenant_key, case=case).order_by(
        "-created_at"
    ).first()


def _persist_inbound_eclaim_payload(
    *,
    tenant_key: str,
    submission: ClaimSubmission,
    parsed,
    xml_s3_key: str,
) -> EclaimPayload:
    existing = EclaimPayload.objects.filter(
        tenant_id=tenant_key,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.REMITTANCE_ADVICE,
        xml_s3_key=xml_s3_key,
    ).first()
    if existing is not None:
        return existing
    payer_license = ""
    if submission.payer_id:
        payer_license = getattr(submission.payer, "license", "") or ""
    return EclaimPayload.objects.create(
        tenant_id=tenant_key,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.REMITTANCE_ADVICE,
        sender_id=parsed.sender_id or "",
        receiver_id=parsed.receiver_id or "",
        payer_id=parsed.id_payer or payer_license,
        xml_s3_key=xml_s3_key,
    )


def _emit_remittance_domain_event(
    *,
    tenant_id: str,
    remittance_id: str,
    era: EraIngestPayload,
    payload: dict[str, Any],
) -> None:
    emit_edch_event(
        REMITTANCE_RECEIVED,
        tenant_id=tenant_id,
        correlation_id=era.transaction_reference,
        resource_type="Remittance",
        resource_id=remittance_id,
        payload={
            "paymentReference": era.payment_reference,
            "transactionReference": era.transaction_reference,
            "claimReference": era.claim_ref,
            "dateSettlement": payload.get("date_settlement"),
            "lineCount": len(era.lines),
            "invalidDenialCodes": era.invalid_denial_codes,
            "eclaimPayloadId": era.eclaim_payload_id,
        },
    )


def _emit_remittance_received(
    *,
    tenant_id: str,
    payload: dict[str, Any],
    async_recon: bool,
) -> Remittance | None:
    if async_recon:
        from apps.integrations.tasks import enqueue_remittance_received

        enqueue_remittance_received(tenant_id=tenant_id, payload=payload)
        return None
    remittance = ingest_remittance(payload, tenant_id=tenant_id)
    run_reconciliation(remittance)
    return remittance


def apply_remittance_advice(
    body: bytes | str | dict[str, Any],
    *,
    tenant_id: str | UUID,
    inbound: EdchInboundMessage | None = None,
    message_id: str | None = None,
    async_recon: bool = True,
) -> RemittanceApplyResult:
    """
    Translate Remittance.Advice onto canonical remittance rows.

    Raises EdchInboundError when the payload has no settleable claims.
    """
    tenant_key = str(tenant_id)
    set_tenant_context(tenant_key)

    if inbound is not None and inbound.processed_at:
        existing = Remittance.objects.filter(
            tenant_id=tenant_key,
            transaction_reference=inbound.matched_correlation_id or inbound.message_id,
        )
        ids = [str(r.id) for r in existing[:20]]
        return RemittanceApplyResult(
            remittance_ids=ids,
            payment_references=list(existing.values_list("payment_reference", flat=True)[:20]),
            transaction_reference=inbound.matched_correlation_id or inbound.message_id,
            duplicate=False,
            claim_count=len(ids),
            replayed=True,
        )

    parsed = parse_remittance_advice(body)
    txn = parsed.transaction_reference or message_id or (inbound.message_id if inbound else None)
    xml_s3_key = (
        f"edch/inbound/remittance/{txn}.xml"
        if txn
        else f"edch/inbound/remittance/{parsed.payment_reference}.xml"
    )
    payloads = to_era_ingest_payloads(
        parsed,
        message_id=txn,
        xml_s3_key=xml_s3_key,
    )
    if not payloads:
        raise EdchInboundError(
            "Remittance.Advice has no Claim/Activity rows; refused to ingest."
        )

    remittance_ids: list[str] = []
    payment_refs: list[str] = []
    payload_ids: list[str] = []
    invalid_codes: list[str] = []
    duplicate_hit = False

    with transaction.atomic():
        for era in payloads:
            invalid_codes.extend(era.invalid_denial_codes)
            submission = _resolve_submission(tenant_key, era.claim_ref)
            if submission is None:
                raise EdchInboundError(
                    f"Remittance.Advice claim {era.claim_ref!r} has no claim_submission."
                )
            if async_recon:
                eclaim_row = _persist_inbound_eclaim_payload(
                    tenant_key=tenant_key,
                    submission=submission,
                    parsed=parsed,
                    xml_s3_key=era.xml_s3_key,
                )
                era.eclaim_payload_id = str(eclaim_row.id)
                payload_ids.append(era.eclaim_payload_id)
            result = _ingest_one(
                tenant_key,
                era,
                async_recon=async_recon,
            )
            if result is None:
                duplicate_hit = True
                continue
            remittance_id, pay_ref, remittance_obj = result
            if not async_recon and remittance_obj is not None:
                eclaim_row = _persist_inbound_eclaim_payload(
                    tenant_key=tenant_key,
                    submission=submission,
                    parsed=parsed,
                    xml_s3_key=era.xml_s3_key,
                )
                era.eclaim_payload_id = str(eclaim_row.id)
                payload_ids.append(era.eclaim_payload_id)
                _emit_remittance_domain_event(
                    tenant_id=tenant_key,
                    remittance_id=remittance_id,
                    era=era,
                    payload=era_payload_to_dict(era),
                )
            if remittance_id and remittance_id != "async":
                remittance_ids.append(remittance_id)
            payment_refs.append(pay_ref)

        if inbound is not None:
            inbound.processed_at = timezone.now()
            inbound.matched_correlation_id = txn
            inbound.save(
                update_fields=["processed_at", "matched_correlation_id", "updated_at"]
            )

    logger.info(
        "EDCH remittance advice applied",
        extra={
            "tenant_id": tenant_key,
            "transaction_reference": txn,
            "claim_count": len(payloads),
            "ingested": len(remittance_ids),
            "duplicate": duplicate_hit,
            "invalid_denial_codes": sorted(set(invalid_codes)),
        },
    )
    return RemittanceApplyResult(
        remittance_ids=remittance_ids,
        payment_references=payment_refs,
        transaction_reference=txn,
        duplicate=duplicate_hit and not remittance_ids,
        claim_count=len(payloads),
        invalid_denial_codes=sorted(set(invalid_codes)),
        eclaim_payload_ids=payload_ids,
    )


def _ingest_one(
    tenant_key: str,
    era: EraIngestPayload,
    *,
    async_recon: bool,
) -> tuple[str, str, Remittance | None] | None:
    payload = era_payload_to_dict(era)
    try:
        remittance = _emit_remittance_received(
            tenant_id=tenant_key, payload=payload, async_recon=async_recon
        )
        if async_recon:
            return ("async", era.payment_reference, None)
        assert remittance is not None
        return str(remittance.id), remittance.payment_reference, remittance
    except DuplicateRemittance:
        existing = Remittance.objects.filter(
            tenant_id=tenant_key,
            transaction_reference=era.transaction_reference,
            claim_submission__claim_id=era.claim_ref,
        ).first()
        if existing is not None:
            return str(existing.id), existing.payment_reference, existing
        return None


def apply_remittance_inbound(
    inbound: EdchInboundMessage,
    *,
    async_recon: bool = True,
) -> RemittanceApplyResult:
    """Translate a stored WP-49 inbound row (Remittance.Advice only)."""
    purpose = inbound.purpose or ""
    if purpose and purpose not in _REMITTANCE_PURPOSES:
        raise EdchInboundError(
            f"Inbound message purpose {purpose!r} is not a Remittance.Advice."
        )
    return apply_remittance_advice(
        inbound.body.encode("utf-8"),
        tenant_id=inbound.tenant_id,
        inbound=inbound,
        message_id=inbound.message_id,
        async_recon=async_recon,
    )

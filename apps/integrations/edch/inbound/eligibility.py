"""
WP-46 — inbound eligibility response → EligibilityCheck (CoverageEligibilityResponse).

Consumes WP-49 inbound rows / raw EDCH payloads. Timeouts stay pending (retry),
never Failed. Wrong correlation ids are rejected — never attached silently.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.common.enums import EligibilityOutcome, EligibilityStatus
from apps.common.tenancy import set_tenant_context
from apps.eligibility.models import EligibilityBenefit, EligibilityCheck, EligibilityCheckItem
from apps.integrations.edch.events import ELIGIBILITY_RESPONSE_RECEIVED, emit_edch_event
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.mappers.to_coverage_eligibility_response import (
    EligibilityCanonical,
    to_coverage_eligibility_response,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
)
from apps.integrations.edch.parsers.eligibility_response import parse_eligibility_response

logger = logging.getLogger(__name__)

_ELIGIBILITY_PURPOSES = frozenset(
    {
        EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
        "Eligibility.Response",
        "Eligibility.Enquiry",
    }
)


@dataclass(slots=True)
class EligibilityApplyResult:
    eligibility_check_id: str
    correlation_id: str
    outcome: str
    status: str
    needs_review: bool
    fhir_id: str
    fhir: dict[str, Any]
    timeout: bool = False
    replayed: bool = False

    def __repr__(self) -> str:
        return (
            f"EligibilityApplyResult(eligibility_check_id={self.eligibility_check_id!r}, "
            f"correlation_id={self.correlation_id!r}, outcome={self.outcome!r}, "
            f"status={self.status!r}, needs_review={self.needs_review}, "
            f"timeout={self.timeout}, replayed={self.replayed})"
        )


def _result_from_check(
    check: EligibilityCheck,
    *,
    correlation_id: str,
    fhir: dict[str, Any] | None = None,
    needs_review: bool = False,
    timeout: bool = False,
    replayed: bool = False,
) -> EligibilityApplyResult:
    fhir_resource = fhir or check.fhir_projection or {
        "resourceType": "CoverageEligibilityResponse",
        "id": check.fhir_coverageeligibilityresponse_id or "",
        "disposition": check.outcome,
    }
    return EligibilityApplyResult(
        eligibility_check_id=str(check.id),
        correlation_id=correlation_id,
        outcome=check.outcome,
        status=check.status,
        needs_review=needs_review or check.status == EligibilityStatus.AMBIGUOUS,
        fhir_id=check.fhir_coverageeligibilityresponse_id or "",
        fhir=fhir_resource,
        timeout=timeout,
        replayed=replayed,
    )


def resolve_eligibility_correlation(
    *,
    tenant_id: str | UUID,
    correlation_id: str | None,
    inbound: EdchInboundMessage | None = None,
) -> EdchCorrelation:
    tenant_key = str(tenant_id)
    token = (correlation_id or "").strip()
    if inbound is not None and inbound.correlation_id is not None:
        row = inbound.correlation
        if row is None:
            row = EdchCorrelation.objects.filter(
                pk=inbound.correlation_id, tenant_id=tenant_key
            ).first()
        if row is not None:
            if token and row.correlation_id != token and row.ack_transaction_id != token:
                raise EdchInboundError(
                    "Eligibility response correlation does not match the inbound row."
                )
            return row
    if not token:
        raise EdchInboundError(
            "Eligibility response has no correlation id; refused to attach."
        )
    row = EdchCorrelation.objects.filter(
        tenant_id=tenant_key,
        correlation_id=token,
        purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
    ).first()
    if row is None:
        raise EdchInboundError(
            "Eligibility response correlation does not match an outbound enquiry."
        )
    return row


def _persist_canonical(check: EligibilityCheck, parsed, canonical: EligibilityCanonical) -> None:
    check.outcome = canonical.outcome
    check.status = canonical.status
    check.network_status = canonical.network_status
    check.effective_from = canonical.effective_from
    check.effective_to = canonical.effective_to
    check.deductible_aed = canonical.deductible_aed
    check.deductible_remaining_aed = canonical.deductible_remaining_aed
    check.referral_required = canonical.referral_required
    check.auth_required = canonical.auth_required
    check.uncertain_fields = canonical.uncertain_fields
    check.fhir_coverageeligibilityresponse_id = canonical.fhir_id
    check.fhir_projection = canonical.fhir
    check.verification_method = "edch"
    check.explanation = "EDCH/DHPO returned the payer eligibility determination."
    check.completed_at = (
        timezone.now() if canonical.status != EligibilityStatus.CHECKING else None
    )
    check.save()

    for item in canonical.items:
        EligibilityCheckItem.objects.update_or_create(
            eligibility_check=check,
            check_type=item.check_type,
            defaults={
                "tenant_id": check.tenant_id,
                "result": item.result,
                "detail": item.detail,
            },
        )

    EligibilityBenefit.objects.filter(eligibility_check=check).delete()
    for benefit in parsed.benefits:
        EligibilityBenefit.objects.create(
            tenant_id=check.tenant_id,
            eligibility_check=check,
            category=benefit.category,
            covered=benefit.covered,
            copay_aed=benefit.copay_aed,
            coinsurance_pct=benefit.coinsurance_pct,
            limit_aed=benefit.limit_aed,
            remaining_aed=benefit.remaining_aed,
            note=benefit.note or "",
        )

    visit = check.visit
    visit.eligibility_state = canonical.outcome
    visit.eligibility_reference = canonical.fhir_id
    visit.save(
        update_fields=["eligibility_state", "eligibility_reference", "updated_at"]
    )
    visit.cases.update(eligibility_reference=canonical.fhir_id)
    if check.agent_run_id:
        check.agent_run.status = (
            "Pending" if canonical.status == EligibilityStatus.CHECKING else "Completed"
        )
        check.agent_run.completed_at = (
            None if canonical.status == EligibilityStatus.CHECKING else timezone.now()
        )
        check.agent_run.save(update_fields=["status", "completed_at", "updated_at"])


def apply_eligibility_response(
    body: bytes | str | dict[str, Any],
    *,
    tenant_id: str | UUID,
    inbound: EdchInboundMessage | None = None,
    correlation_id: str | None = None,
) -> EligibilityApplyResult:
    """
    Translate an EDCH eligibility response onto the correlated EligibilityCheck.

    Raises EdchInboundError when the correlation id is missing or unknown.
    """
    tenant_key = str(tenant_id)
    set_tenant_context(tenant_key)
    if inbound is not None and inbound.processed_at:
        row = inbound.correlation
        if row is not None and row.eligibility_check_id:
            check = EligibilityCheck.objects.get(
                pk=row.eligibility_check_id, tenant_id=tenant_key
            )
            return _result_from_check(
                check,
                correlation_id=row.correlation_id,
                needs_review=check.status == EligibilityStatus.AMBIGUOUS,
                replayed=True,
            )

    parsed = parse_eligibility_response(body)
    row = resolve_eligibility_correlation(
        tenant_id=tenant_key,
        correlation_id=correlation_id or parsed.correlation_id,
        inbound=inbound,
    )
    if row.eligibility_check_id is None:
        raise EdchInboundError(
            "Outbound eligibility correlation has no EligibilityCheck; "
            "refused to attach."
        )
    check = EligibilityCheck.objects.select_related(
        "visit", "visit__coverage", "visit__coverage__payer", "case"
    ).get(pk=row.eligibility_check_id, tenant_id=tenant_key)
    visit = check.visit
    coverage = getattr(visit, "coverage", None) if visit is not None else None
    payer = getattr(coverage, "payer", None) if coverage is not None else None
    if check.case_id is None and row.case_id:
        check.case_id = row.case_id
    canonical = to_coverage_eligibility_response(
        parsed,
        correlation_id=row.correlation_id,
        procedure_code=row.procedure_code or "",
        service_date=row.service_date,
        patient_id=str(visit.patient_id) if visit is not None and visit.patient_id else None,
        coverage_id=str(coverage.id) if coverage is not None else None,
        case_id=str(check.case_id) if check.case_id else None,
        payer_code=getattr(payer, "payer_code", "") or "",
        payer_name=getattr(payer, "name", "") or "",
        request_id=str(check.id),
    )
    with transaction.atomic():
        _persist_canonical(check, parsed, canonical)
        row.status = EdchCorrelationStatus.RESPONDED
        row.failure_reason = None
        row.save(update_fields=["status", "failure_reason", "updated_at"])
        if inbound is not None:
            inbound.correlation = row
            inbound.matched_correlation_id = row.correlation_id
            inbound.processed_at = timezone.now()
            inbound.save(
                update_fields=[
                    "correlation",
                    "matched_correlation_id",
                    "processed_at",
                    "updated_at",
                ]
            )
    logger.info(
        "EDCH eligibility response applied",
        extra={
            "tenant_id": tenant_key,
            "correlation_id": row.correlation_id,
            "eligibility_check_id": str(check.id),
            "outcome": canonical.outcome,
            "status": canonical.status,
            "needs_review": canonical.needs_review,
            "benefit_count": len(parsed.benefits),
        },
    )
    emit_edch_event(
        ELIGIBILITY_RESPONSE_RECEIVED,
        tenant_id=tenant_key,
        correlation_id=row.correlation_id,
        resource_type="CoverageEligibilityResponse",
        resource_id=str(check.id),
        payload={
            "outcome": canonical.outcome,
            "status": canonical.status,
            "fhirId": canonical.fhir_id,
        },
    )
    check.refresh_from_db()
    return _result_from_check(
        check,
        correlation_id=row.correlation_id,
        fhir=canonical.fhir,
        needs_review=canonical.needs_review,
    )


def apply_eligibility_timeout(
    *,
    tenant_id: str | UUID,
    correlation_id: str,
    reason: str = "edch_timeout",
    http_like_status: int = 504,
) -> EligibilityApplyResult:
    """Timeout / 503-504: pending + retry metadata. Never marks the check Failed."""
    tenant_key = str(tenant_id)
    set_tenant_context(tenant_key)
    row = resolve_eligibility_correlation(
        tenant_id=tenant_key, correlation_id=correlation_id
    )
    if row.eligibility_check_id is None:
        raise EdchInboundError(
            "Outbound eligibility correlation has no EligibilityCheck; "
            "refused to attach timeout."
        )
    check = EligibilityCheck.objects.get(pk=row.eligibility_check_id, tenant_id=tenant_key)
    uncertain = list(check.uncertain_fields or [])
    marker = f"timeout:{http_like_status}:{reason}"
    if marker not in uncertain:
        uncertain.append(marker)
    check.outcome = EligibilityOutcome.PENDING
    check.status = EligibilityStatus.CHECKING
    check.uncertain_fields = uncertain
    check.completed_at = None
    check.save(
        update_fields=[
            "outcome",
            "status",
            "uncertain_fields",
            "completed_at",
            "updated_at",
        ]
    )
    if row.status != EdchCorrelationStatus.FAILED:
        row.status = EdchCorrelationStatus.AWAITING_RESPONSE
        row.failure_reason = None
        row.save(update_fields=["status", "failure_reason", "updated_at"])
    logger.info(
        "EDCH eligibility timeout recorded as pending",
        extra={
            "tenant_id": tenant_key,
            "correlation_id": row.correlation_id,
            "eligibility_check_id": str(check.id),
            "http_like_status": http_like_status,
        },
    )
    return _result_from_check(
        check, correlation_id=row.correlation_id, timeout=True
    )


def apply_eligibility_inbound(inbound: EdchInboundMessage) -> EligibilityApplyResult:
    """Translate a stored WP-49 inbound row (eligibility only)."""
    purpose = inbound.purpose or ""
    if purpose and purpose not in _ELIGIBILITY_PURPOSES:
        raise EdchInboundError(
            f"Inbound message purpose {purpose!r} is not an eligibility response."
        )
    return apply_eligibility_response(
        inbound.body.encode("utf-8"),
        tenant_id=inbound.tenant_id,
        inbound=inbound,
        correlation_id=inbound.matched_correlation_id,
    )

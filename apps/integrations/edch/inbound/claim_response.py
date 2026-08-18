"""
WP-47 — inbound Prior.Authorization → AuthorizationRequest (ClaimResponse).

Ack does not finalize Approved. Technical DHPO rejects stay off the clinical
path. Timeouts stay pending (retry). Wrong correlation ids are rejected.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.claims.models import Case
from apps.common.enums import (
    AgentDecisionValue,
    AuthRequirement,
    DecisionStatus,
    DocumentState,
    SubmissionStatus,
)
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.classification import (
    ACK,
    CLINICAL_DECISION,
    TECHNICAL_REJECT,
    TIMEOUT,
    classify_prior_authorization,
)
from apps.integrations.edch.events import PREAUTH_DECISION_RECEIVED, emit_edch_event
from apps.integrations.edch.exceptions import EdchInboundError
from apps.integrations.edch.mappers.to_claim_response import (
    ClaimResponseCanonical,
    to_claim_response,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
)
from apps.integrations.edch.parsers.prior_authorization_response import (
    parse_prior_authorization_response,
)
from apps.preauth.models import AuthorizationRequest, DocumentRequirement
from apps.preauth.services import apply_auth_status_update

logger = logging.getLogger(__name__)

_PRIOR_PURPOSES = frozenset(
    {
        EdchCorrelationPurpose.PRIOR_REQUEST,
        "Prior.Authorization",
        "Prior.Request",
    }
)

_AGENT_FOR_DECISION = {
    DecisionStatus.APPROVED: AgentDecisionValue.APPROVE,
    DecisionStatus.DENIED: AgentDecisionValue.DENY,
    DecisionStatus.PARTIALLY_APPROVED: AgentDecisionValue.PARTIAL,
}


@dataclass(slots=True)
class ClaimResponseApplyResult:
    authorization_request_id: str
    case_id: str
    correlation_id: str
    kind: str
    decision: str
    fhir_id: str
    fhir: dict[str, Any]
    invalid_denial_codes: list[str]
    timeout: bool = False
    replayed: bool = False

    def __repr__(self) -> str:
        return (
            f"ClaimResponseApplyResult(authorization_request_id={self.authorization_request_id!r}, "
            f"correlation_id={self.correlation_id!r}, kind={self.kind!r}, "
            f"decision={self.decision!r}, timeout={self.timeout}, replayed={self.replayed})"
        )


def _result_from_auth(
    auth: AuthorizationRequest,
    *,
    correlation_id: str,
    kind: str,
    fhir: dict[str, Any] | None = None,
    invalid_denial_codes: list[str] | None = None,
    timeout: bool = False,
    replayed: bool = False,
) -> ClaimResponseApplyResult:
    fhir_resource = fhir or {
        "resourceType": "ClaimResponse",
        "id": auth.fhir_claimresponse_id or "",
        "disposition": auth.payer_decision,
    }
    return ClaimResponseApplyResult(
        authorization_request_id=str(auth.id),
        case_id=str(auth.case_id),
        correlation_id=correlation_id,
        kind=kind,
        decision=auth.payer_decision,
        fhir_id=auth.fhir_claimresponse_id or "",
        fhir=fhir_resource,
        invalid_denial_codes=list(invalid_denial_codes or []),
        timeout=timeout,
        replayed=replayed,
    )


def resolve_prior_request_correlation(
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
                    "Prior authorization correlation does not match the inbound row."
                )
            if row.purpose != EdchCorrelationPurpose.PRIOR_REQUEST:
                raise EdchInboundError(
                    "Inbound prior authorization is not correlated to a Prior.Request."
                )
            return row
    if not token:
        raise EdchInboundError(
            "Prior authorization response has no correlation id; refused to attach."
        )
    row = EdchCorrelation.objects.filter(
        tenant_id=tenant_key,
        correlation_id=token,
        purpose=EdchCorrelationPurpose.PRIOR_REQUEST,
    ).first()
    if row is None:
        raise EdchInboundError(
            "Prior authorization correlation does not match an outbound Prior.Request."
        )
    return row


def _ensure_authorization_request(case: Case) -> AuthorizationRequest:
    auth = AuthorizationRequest.objects.filter(case=case).first()
    if auth is not None:
        return auth
    auth, _ = AuthorizationRequest.objects.get_or_create(
        case=case,
        defaults={
            "tenant_id": case.tenant_id,
            "requirement": AuthRequirement.REQUIRED,
            "submission_status": SubmissionStatus.SUBMITTED,
            "payer_decision": DecisionStatus.PENDING,
        },
    )
    return auth


def _top_factors(canonical: ClaimResponseCanonical) -> list[dict[str, Any]]:
    factors: list[dict[str, Any]] = []
    for code in canonical.denial_codes:
        factors.append({"type": "denial_code", "code": code, "valid": True})
    for code in canonical.invalid_denial_codes:
        factors.append({"type": "invalid_denial_code", "code": code, "valid": False})
    for message in canonical.technical_errors:
        factors.append({"type": "technical_reject", "message": message})
    for key in canonical.residual:
        factors.append({"type": "unmapped_field", "field": key})
    return factors


def _apply_service_lines(case: Case, canonical: ClaimResponseCanonical) -> None:
    if canonical.kind != CLINICAL_DECISION:
        return
    lines = {str(line.activity_id): line for line in case.service_lines.all()}
    if not canonical.items:
        if canonical.decision in {
            DecisionStatus.APPROVED,
            DecisionStatus.DENIED,
            DecisionStatus.MORE_INFORMATION_REQUIRED,
        }:
            for line in lines.values():
                line.auth_decision = canonical.decision
                if canonical.prior_auth_ref:
                    line.prior_authorization_id = canonical.prior_auth_ref
                line.save(
                    update_fields=[
                        "auth_decision",
                        "prior_authorization_id",
                        "updated_at",
                    ]
                )
        return
    for item in canonical.items:
        line = lines.get(str(item.activity_id))
        if line is None:
            continue
        line.auth_decision = item.decision
        if item.approved_amount_aed is not None and item.decision == DecisionStatus.APPROVED:
            line.approved_amount_aed = item.approved_amount_aed
        if item.prior_authorization_id:
            line.prior_authorization_id = item.prior_authorization_id
        line.save(
            update_fields=[
                "auth_decision",
                "approved_amount_aed",
                "prior_authorization_id",
                "updated_at",
            ]
        )


def _apply_missing_documents(auth: AuthorizationRequest, labels: list[str]) -> None:
    if not labels:
        return
    for label in labels:
        DocumentRequirement.objects.update_or_create(
            authorization_request=auth,
            label=label,
            defaults={
                "tenant_id": auth.tenant_id,
                "state": DocumentState.REQUESTED,
            },
        )


def _apply_clinical(
    auth: AuthorizationRequest,
    case: Case,
    canonical: ClaimResponseCanonical,
    *,
    source: str,
) -> None:
    apply_auth_status_update(
        auth,
        payer_decision=canonical.decision,
        submission_status=SubmissionStatus.ACKNOWLEDGED,
        missing_documents=canonical.missing_documents,
        fhir_claimresponse_id=canonical.fhir_id,
        expires_at=canonical.expires_at,
        top_factors=_top_factors(canonical),
        source=source,
    )
    agent = _AGENT_FOR_DECISION.get(canonical.decision)
    if agent and case.agent_decision != agent:
        case.agent_decision = agent
        case.save(update_fields=["agent_decision", "updated_at"])
    _apply_service_lines(case, canonical)
    _apply_missing_documents(auth, canonical.missing_documents)


def _apply_ack(auth: AuthorizationRequest, *, source: str) -> None:
    apply_auth_status_update(
        auth,
        payer_decision=None,
        submission_status=SubmissionStatus.ACKNOWLEDGED,
        source=source,
    )


def _apply_technical(
    auth: AuthorizationRequest,
    canonical: ClaimResponseCanonical,
    *,
    source: str,
) -> None:
    apply_auth_status_update(
        auth,
        payer_decision=None,
        submission_status=SubmissionStatus.REJECTED,
        top_factors=_top_factors(canonical),
        source=source,
    )


def apply_claim_response(
    body: bytes | str | dict[str, Any],
    *,
    tenant_id: str | UUID,
    inbound: EdchInboundMessage | None = None,
    correlation_id: str | None = None,
) -> ClaimResponseApplyResult:
    """
    Translate an EDCH Prior.Authorization onto the correlated AuthorizationRequest.

    Raises EdchInboundError when the correlation id is missing or unknown.
    """
    tenant_key = str(tenant_id)
    set_tenant_context(tenant_key)
    if inbound is not None and inbound.processed_at:
        row = inbound.correlation
        if row is not None and row.case_id:
            auth = AuthorizationRequest.objects.filter(
                case_id=row.case_id, tenant_id=tenant_key
            ).first()
            if auth is not None:
                return _result_from_auth(
                    auth,
                    correlation_id=row.correlation_id,
                    kind=CLINICAL_DECISION
                    if auth.payer_decision != DecisionStatus.PENDING
                    else ACK,
                    replayed=True,
                )

    parsed = parse_prior_authorization_response(body)
    row = resolve_prior_request_correlation(
        tenant_id=tenant_key,
        correlation_id=correlation_id or parsed.correlation_id,
        inbound=inbound,
    )
    if row.case_id is None:
        raise EdchInboundError(
            "Outbound Prior.Request correlation has no Case; refused to attach."
        )
    case = Case.objects.prefetch_related("service_lines").get(
        pk=row.case_id, tenant_id=tenant_key
    )
    kind = classify_prior_authorization(parsed)
    canonical = to_claim_response(parsed, correlation_id=row.correlation_id, kind=kind)
    auth = _ensure_authorization_request(case)

    with transaction.atomic():
        if kind == CLINICAL_DECISION:
            _apply_clinical(auth, case, canonical, source="edch")
            row.status = EdchCorrelationStatus.RESPONDED
            row.failure_reason = None
        elif kind == TECHNICAL_REJECT:
            _apply_technical(auth, canonical, source="edch")
            row.status = EdchCorrelationStatus.FAILED
            row.failure_reason = "technical_reject"
        elif kind == TIMEOUT:
            apply_auth_status_update(auth, payer_decision=None, source="edch")
            if row.status != EdchCorrelationStatus.FAILED:
                row.status = EdchCorrelationStatus.AWAITING_RESPONSE
                row.failure_reason = None
        else:
            _apply_ack(auth, source="edch")
            if row.status != EdchCorrelationStatus.FAILED:
                row.status = EdchCorrelationStatus.AWAITING_RESPONSE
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
        "EDCH prior authorization response applied",
        extra={
            "tenant_id": tenant_key,
            "correlation_id": row.correlation_id,
            "case_id": str(case.id),
            "kind": kind,
            "decision": canonical.decision,
            "invalid_denial_codes": canonical.invalid_denial_codes,
        },
    )
    if kind == CLINICAL_DECISION:
        emit_edch_event(
            PREAUTH_DECISION_RECEIVED,
            tenant_id=tenant_key,
            correlation_id=row.correlation_id,
            resource_type="ClaimResponse",
            resource_id=str(auth.id),
            payload={
                "caseId": str(case.id),
                "decision": canonical.decision,
                "fhirId": canonical.fhir_id,
                "kind": kind,
            },
        )
    auth.refresh_from_db()
    return _result_from_auth(
        auth,
        correlation_id=row.correlation_id,
        kind=kind,
        fhir=canonical.fhir,
        invalid_denial_codes=canonical.invalid_denial_codes,
        timeout=kind == TIMEOUT,
    )


def apply_claim_response_timeout(
    *,
    tenant_id: str | UUID,
    correlation_id: str,
    reason: str = "edch_timeout",
    http_like_status: int = 504,
) -> ClaimResponseApplyResult:
    """Timeout / 503-504: pending + retry metadata. Never marks the request Denied."""
    tenant_key = str(tenant_id)
    set_tenant_context(tenant_key)
    row = resolve_prior_request_correlation(
        tenant_id=tenant_key, correlation_id=correlation_id
    )
    if row.case_id is None:
        raise EdchInboundError(
            "Outbound Prior.Request correlation has no Case; refused to attach timeout."
        )
    case = Case.objects.get(pk=row.case_id, tenant_id=tenant_key)
    auth = _ensure_authorization_request(case)
    factors = list(auth.top_factors or [])
    marker = {"type": "timeout", "http_like_status": http_like_status, "reason": reason}
    if marker not in factors:
        factors.append(marker)
    apply_auth_status_update(
        auth,
        payer_decision=None,
        top_factors=factors,
        source="edch",
    )
    if row.status != EdchCorrelationStatus.FAILED:
        row.status = EdchCorrelationStatus.AWAITING_RESPONSE
        row.failure_reason = None
        row.save(update_fields=["status", "failure_reason", "updated_at"])
    logger.info(
        "EDCH prior authorization timeout recorded as pending",
        extra={
            "tenant_id": tenant_key,
            "correlation_id": row.correlation_id,
            "case_id": str(case.id),
            "http_like_status": http_like_status,
        },
    )
    auth.refresh_from_db()
    return _result_from_auth(
        auth, correlation_id=row.correlation_id, kind=TIMEOUT, timeout=True
    )


def apply_claim_response_inbound(inbound: EdchInboundMessage) -> ClaimResponseApplyResult:
    """Translate a stored WP-49 inbound row (prior authorization only)."""
    purpose = inbound.purpose or ""
    if purpose and purpose not in _PRIOR_PURPOSES:
        raise EdchInboundError(
            f"Inbound message purpose {purpose!r} is not a prior authorization response."
        )
    return apply_claim_response(
        inbound.body.encode("utf-8"),
        tenant_id=inbound.tenant_id,
        inbound=inbound,
        correlation_id=inbound.matched_correlation_id,
    )


# Explicit aliases — SOW names this ClaimResponse; eClaimLink file is Prior.Authorization.
apply_prior_authorization_response = apply_claim_response
apply_prior_authorization_timeout = apply_claim_response_timeout
apply_prior_authorization_inbound = apply_claim_response_inbound

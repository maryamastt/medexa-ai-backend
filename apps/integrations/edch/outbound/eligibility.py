"""
WP-43 — outbound eligibility enquiry (CoverageEligibilityRequest → EDCH).

Translates a canonical eligibility check (WP-34 shape; persisted as
``EligibilityCheck`` + Coverage + Visit until WP-34 ships) into the EDCH
eligibility message, routes PayerID/ReceiverID, stamps a correlation id for
WP-46, and either queues or marks dispatched.

SOAP Upload / poll belongs to WP-49. This module never logs MemberID.
"""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Protocol
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.claims.models import Coverage, Payer
from apps.common.tenancy import set_tenant_context
from apps.eligibility.models import EligibilityCheck
from apps.integrations.edch.auth import EdchSession
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import (
    EdchEligibilityError,
    EdchRoutingError,
    EdchTransportError,
)
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
)
from apps.integrations.edch.routing.payer_router import PayerRoute, apply_receiver_overlay, resolve_payer_route
from apps.integrations.edch.transport.soap_client import (
    SoapEligibilityTransport,
    TransportAck,
)

logger = logging.getLogger(__name__)

_IN_FLIGHT = (
    EdchCorrelationStatus.QUEUED,
    EdchCorrelationStatus.DISPATCHED,
    EdchCorrelationStatus.AWAITING_RESPONSE,
)
_PROCEDURE_SPLIT = re.compile(r"\s*[—–\-]+\s*", re.UNICODE)
_PHI_PAYLOAD_KEYS = frozenset(
    {"MemberID", "EmiratesIDNumber", "member_id", "emirates_id"}
)


class EligibilityTransport(Protocol):
    """WP-49 plug-in. SOAP is the default for realtime dispatch."""

    def send_eligibility(self, session: EdchSession, payload: dict[str, Any]): ...


class NoopEligibilityTransport:
    def send_eligibility(self, session: EdchSession, payload: dict[str, Any]) -> None:
        return None


@dataclass(frozen=True, slots=True)
class EligibilityEnquiry:
    tenant_id: str
    member_id: str
    payer: Payer
    tpa: Any
    service_date: date
    procedure_code: str
    procedure_description: str
    purpose: str = "validation"
    emirates_id: str | None = None
    eligibility_check_id: str | None = None
    visit_id: str | None = None
    case_id: str | None = None


@dataclass(slots=True)
class EligibilityDispatchResult:
    correlation_id: str
    sender_id: str
    receiver_id: str
    payer_id: str
    via_tpa: bool
    status: str
    procedure_code: str
    service_date: date | None
    queued: bool
    payload: dict[str, Any] = field(repr=False)

    def __repr__(self) -> str:
        return (
            f"EligibilityDispatchResult(correlation_id={self.correlation_id!r}, "
            f"sender_id={self.sender_id!r}, receiver_id={self.receiver_id!r}, "
            f"payer_id={self.payer_id!r}, via_tpa={self.via_tpa}, "
            f"status={self.status!r}, procedure_code={self.procedure_code!r}, "
            f"service_date={self.service_date!r}, queued={self.queued})"
        )


def redact_eligibility_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Safe copy for logs — PHI field values replaced."""

    def _walk(value: Any) -> Any:
        if isinstance(value, dict):
            return {
                k: ("***" if k in _PHI_PAYLOAD_KEYS else _walk(v))
                for k, v in value.items()
            }
        if isinstance(value, list):
            return [_walk(v) for v in value]
        return value

    return _walk(payload)


def split_procedure(raw: str) -> tuple[str, str]:
    """
    Split ``72148 — MRI lumbar spine`` into CPT + description (SOW WP-53 shape).
    """
    text = (raw or "").strip()
    if not text:
        raise EdchEligibilityError(
            "Requested procedure is required on the eligibility enquiry."
        )
    parts = _PROCEDURE_SPLIT.split(text, maxsplit=1)
    code = parts[0].strip()
    description = parts[1].strip() if len(parts) > 1 else ""
    if not code:
        raise EdchEligibilityError(
            "Requested procedure code is empty after parsing."
        )
    return code, description


def _require(value: Any, field: str) -> Any:
    if value is None or (isinstance(value, str) and not value.strip()):
        raise EdchEligibilityError(
            f"Eligibility enquiry is missing required field {field!r}; "
            "rejected before dispatch."
        )
    return value


def _as_date(value: Any, field: str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return date.fromisoformat(value.strip()[:10])
        except ValueError as exc:
            raise EdchEligibilityError(
                f"Eligibility enquiry field {field!r} is not a valid date."
            ) from exc
    raise EdchEligibilityError(
        f"Eligibility enquiry is missing required field {field!r}; "
        "rejected before dispatch."
    )


def enquiry_from_check(check: EligibilityCheck) -> EligibilityEnquiry:
    """Project EligibilityCheck + Coverage + Visit into an EDCH enquiry DTO."""
    visit = check.visit
    coverage: Coverage | None = None
    if visit is not None:
        coverage = visit.coverage
    if coverage is None and check.case_id:
        coverage = check.case.coverage
    if coverage is None:
        raise EdchEligibilityError(
            "Eligibility enquiry has no Coverage (patient insurance); "
            "rejected before dispatch."
        )

    member_id = (coverage.get_member_id() or "").strip()
    _require(member_id, "member_id")

    service_date = None
    if visit is not None and visit.checked_in_at:
        service_date = visit.checked_in_at.date()
    _require(service_date, "service_date")

    code, description = _procedure_from_visit(visit)
    emirates_id = None
    if visit is not None:
        emirates_id = visit.get_emirates_id() or (
            visit.patient.get_emirates_id() if visit.patient_id else None
        )

    return EligibilityEnquiry(
        tenant_id=str(check.tenant_id),
        member_id=member_id,
        payer=coverage.payer,
        tpa=coverage.tpa,
        service_date=service_date,
        procedure_code=code,
        procedure_description=description,
        emirates_id=emirates_id or None,
        eligibility_check_id=str(check.id),
        visit_id=str(visit.id) if visit is not None else None,
        case_id=str(check.case_id) if check.case_id else None,
    )


def _procedure_from_visit(visit) -> tuple[str, str]:
    order = (
        visit.service_orders.select_related("code").order_by("ordered_at", "id").first()
        if visit is not None
        else None
    )
    if order is None:
        raise EdchEligibilityError(
            "Eligibility enquiry has no requested procedure (CPT); "
            "rejected before dispatch."
        )
    code = str(order.code_id or "").strip()
    description = (order.description or getattr(order.code, "description", "") or "").strip()
    _require(code, "procedure")
    return code, description


def enquiry_from_fhir(
    resource: dict[str, Any],
    *,
    tenant_id: str,
    coverage: Coverage | None = None,
) -> EligibilityEnquiry:
    """
    Map a FHIR R4 CoverageEligibilityRequest dict (WP-34 shape) to an enquiry.

    ``coverage`` is required unless ``insurance[0].coverage.reference`` is a
    Coverage UUID this tenant owns.
    """
    if not isinstance(resource, dict):
        raise EdchEligibilityError(
            "Eligibility enquiry FHIR payload must be an object."
        )
    resource_type = resource.get("resourceType")
    if resource_type and resource_type != "CoverageEligibilityRequest":
        raise EdchEligibilityError(
            f"Expected CoverageEligibilityRequest, got {resource_type!r}."
        )
    purposes = resource.get("purpose") or ["validation"]
    if isinstance(purposes, str):
        purposes = [purposes]
    purpose = str(purposes[0]) if purposes else "validation"

    service_date = _as_date(
        resource.get("servicedDate") or resource.get("servicedPeriod", {}).get("start"),
        "servicedDate",
    )
    code, description = _procedure_from_fhir_item(resource.get("item") or [])

    resolved = coverage or _coverage_from_fhir(resource, tenant_id=tenant_id)
    if resolved is None:
        raise EdchEligibilityError(
            "CoverageEligibilityRequest has no resolvable Coverage; "
            "rejected before dispatch."
        )
    member_id = (resolved.get_member_id() or "").strip()
    _require(member_id, "member_id")

    return EligibilityEnquiry(
        tenant_id=str(tenant_id),
        member_id=member_id,
        payer=resolved.payer,
        tpa=resolved.tpa,
        service_date=service_date,
        procedure_code=code,
        procedure_description=description,
        purpose=purpose,
        eligibility_check_id=None,
        visit_id=None,
        case_id=None,
    )


def _coverage_from_fhir(resource: dict[str, Any], *, tenant_id: str) -> Coverage | None:
    insurance = resource.get("insurance") or []
    if not insurance:
        return None
    ref = (insurance[0].get("coverage") or {}).get("reference") or ""
    # "Coverage/<uuid>"
    cov_id = ref.rsplit("/", 1)[-1].strip() if ref else ""
    if not cov_id:
        return None
    try:
        return Coverage.objects.select_related("payer", "tpa").get(
            pk=cov_id, tenant_id=tenant_id
        )
    except (Coverage.DoesNotExist, ValueError):
        return None


def _procedure_from_fhir_item(items: list[Any]) -> tuple[str, str]:
    if not items:
        raise EdchEligibilityError(
            "CoverageEligibilityRequest.item (requested procedure) is required; "
            "rejected before dispatch."
        )
    product = items[0].get("productOrService") or {}
    coding = product.get("coding") or []
    if coding:
        code = str(coding[0].get("code") or "").strip()
        display = str(coding[0].get("display") or product.get("text") or "").strip()
        _require(code, "item.productOrService.coding.code")
        return code, display
    text = str(product.get("text") or "").strip()
    return split_procedure(text)


def build_edch_payload(
    enquiry: EligibilityEnquiry,
    *,
    session: EdchSession,
    route: PayerRoute,
    correlation_id: str,
) -> dict[str, Any]:
    today = timezone.localdate()
    return {
        "Header": {
            "SenderID": session.sender_id,
            "ReceiverID": route.receiver_id,
            "TransactionDate": today.isoformat(),
            "RecordCount": 1,
            "DispositionFlag": session.environment,
        },
        "EligibilityRequest": {
            "PayerID": route.payer_id,
            "MemberID": enquiry.member_id,
            "EmiratesIDNumber": enquiry.emirates_id or "",
            "ServiceDate": enquiry.service_date.isoformat(),
            "Purpose": enquiry.purpose,
            "Procedure": {
                "Code": enquiry.procedure_code,
                "Description": enquiry.procedure_description,
            },
        },
        "CorrelationID": correlation_id,
    }


def _existing_in_flight(check: EligibilityCheck) -> EdchCorrelation | None:
    return (
        EdchCorrelation.objects.filter(
            tenant_id=check.tenant_id,
            eligibility_check=check,
            purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
            status__in=_IN_FLIGHT,
        )
        .order_by("-created_at")
        .first()
    )


def _result_from_row(row: EdchCorrelation) -> EligibilityDispatchResult:
    return EligibilityDispatchResult(
        correlation_id=row.correlation_id,
        sender_id=row.sender_id,
        receiver_id=row.receiver_id,
        payer_id=row.payer_id,
        via_tpa=row.via_tpa,
        status=row.status,
        procedure_code=row.procedure_code or "",
        service_date=row.service_date,
        queued=row.status == EdchCorrelationStatus.QUEUED,
        payload=row.payload or {},
    )


def submit_eligibility(
    check: EligibilityCheck,
    *,
    client: EdchClient | None = None,
    transport: EligibilityTransport | None = None,
) -> EligibilityDispatchResult:
    """
    Validate, route, correlate, and queue/dispatch an eligibility enquiry.

    Reuses an in-flight correlation for the same check (idempotent retry).
    """
    check = (
        EligibilityCheck.objects.select_related(
            "visit",
            "visit__coverage",
            "visit__coverage__payer",
            "visit__coverage__tpa",
            "visit__patient",
            "case",
            "case__coverage",
            "case__coverage__payer",
            "case__coverage__tpa",
        ).get(pk=check.pk)
    )
    existing = _existing_in_flight(check)
    if existing is not None:
        return _result_from_row(existing)

    enquiry = enquiry_from_check(check)
    return _dispatch(enquiry, client=client, transport=transport)


def submit_eligibility_from_fhir(
    resource: dict[str, Any],
    *,
    tenant_id: str | UUID,
    coverage: Coverage | None = None,
    client: EdchClient | None = None,
    transport: EligibilityTransport | None = None,
) -> EligibilityDispatchResult:
    enquiry = enquiry_from_fhir(resource, tenant_id=str(tenant_id), coverage=coverage)
    return _dispatch(enquiry, client=client, transport=transport)


def _dispatch(
    enquiry: EligibilityEnquiry,
    *,
    client: EdchClient | None,
    transport: EligibilityTransport | None,
) -> EligibilityDispatchResult:
    try:
        route = resolve_payer_route(enquiry.payer, enquiry.tpa)
    except EdchRoutingError:
        raise

    edch = client or EdchClient()
    set_tenant_context(enquiry.tenant_id)
    session = edch.get_session(enquiry.tenant_id)
    overlay = None
    creds = getattr(session, "credentials", None)
    if creds is not None and hasattr(creds, "receiver_id_for"):
        overlay = creds.receiver_id_for(enquiry.payer.payer_code)
    route = apply_receiver_overlay(route, overlay)
    correlation_id = str(uuid.uuid4())
    payload = build_edch_payload(
        enquiry, session=session, route=route, correlation_id=correlation_id
    )

    settings = edch.settings if client is not None else get_edch_settings()
    queued = settings.eligibility_dispatch_mode != "realtime"
    ack = None
    if not queued:
        sender = transport or SoapEligibilityTransport()
        ack = sender.send_eligibility(session, payload)
        if isinstance(ack, TransportAck) and not ack.ok:
            raise EdchTransportError(
                f"EDCH eligibility upload failed ({ack.error_code or 'unknown'})."
            )

    if queued:
        status = EdchCorrelationStatus.QUEUED
    elif isinstance(ack, TransportAck) and ack.ok:
        status = EdchCorrelationStatus.AWAITING_RESPONSE
    else:
        status = EdchCorrelationStatus.DISPATCHED

    with transaction.atomic():
        row = EdchCorrelation.objects.create(
            tenant_id=enquiry.tenant_id,
            correlation_id=correlation_id,
            purpose=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
            status=status,
            sender_id=session.sender_id,
            receiver_id=route.receiver_id,
            payer_id=route.payer_id,
            via_tpa=route.via_tpa,
            service_date=enquiry.service_date,
            procedure_code=enquiry.procedure_code,
            procedure_description=enquiry.procedure_description,
            payload=payload,
            eligibility_check_id=enquiry.eligibility_check_id,
            visit_id=enquiry.visit_id,
            case_id=enquiry.case_id,
            dispatched_at=None if queued else timezone.now(),
            ack_transaction_id=getattr(ack, "transaction_id", None),
            transport_operation=getattr(ack, "operation", None),
        )

    logger.info(
        "EDCH eligibility enquiry prepared",
        extra={
            "correlation_id": correlation_id,
            "tenant_id": enquiry.tenant_id,
            "sender_id": session.sender_id,
            "receiver_id": route.receiver_id,
            "payer_id": route.payer_id,
            "via_tpa": route.via_tpa,
            "procedure_code": enquiry.procedure_code,
            "status": status,
            "payload": redact_eligibility_payload(payload),
        },
    )
    return _result_from_row(row)

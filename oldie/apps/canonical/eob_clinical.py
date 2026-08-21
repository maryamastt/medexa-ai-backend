"""Slice F — EOB / PaymentReconciliation write helpers (WP-38)."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.constants import CODE_DOMAIN_RULE
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.canonical.profiles.eob import (
    build_eob_fhir,
    build_payment_reconciliation_fhir,
)
from apps.canonical.provenance import DjangoProvenanceWriter
from apps.canonical.quarantine import DjangoQuarantineStore
from apps.canonical.services import CanonicalWriteService, DjangoAuditWriter
from apps.canonical.terminology import DjangoTerminologyService
from apps.canonical.validation.pipeline import Wp41Validator
from apps.canonical.wiring import build_relational_store


def _svc() -> CanonicalWriteService:
    return CanonicalWriteService(
        validator=Wp41Validator(DjangoTerminologyService()),
        store=build_relational_store(),
        quarantine=DjangoQuarantineStore(),
        provenance=DjangoProvenanceWriter(),
        audit=DjangoAuditWriter(),
    )


def create_eob(*, tenant_id: UUID, actor: str = "system", **kwargs):
    fhir = build_eob_fhir(**kwargs)
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.explanation-of-benefits.create",
            deciding_agent="system",
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="explanationOfBenefit",
                    issue="persist_failed",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc


def create_payment_reconciliation(
    *,
    tenant_id: UUID,
    actor: str = "system",
    rule_ids: list[str] | None = None,
    **kwargs,
):
    fhir = build_payment_reconciliation_fhir(**kwargs)
    deciding = "rule" if rule_ids else "human"
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.payment-reconciliations.create",
            deciding_agent=deciding,
            rule_ids=rule_ids or [],
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="paymentReconciliation",
                    issue="persist_failed",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc
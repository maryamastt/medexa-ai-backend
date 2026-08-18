"""Slice E — CoverageEligibilityRequest / Response write helpers (WP-34)."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.constants import CODE_DOMAIN_RULE, CODE_INVALID_CODE
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.canonical.profiles.eligibility import (
    build_coverage_eligibility_request_fhir,
    build_coverage_eligibility_response_fhir,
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


def create_eligibility_request(*, tenant_id: UUID, actor: str = "system", **kwargs):
    fhir = build_coverage_eligibility_request_fhir(**kwargs)
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.coverage-eligibility-requests.create",
            deciding_agent="system",
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="coverageEligibilityRequest",
                    issue="persist_failed",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc


def create_eligibility_response(
    *,
    tenant_id: UUID,
    actor: str = "system",
    rule_ids: list[str] | None = None,
    model_invocation_id: UUID | None = None,
    **kwargs,
):
    """
    Group D stores the canonical Response.
    Group F (Eligibility Agent) will *produce* it later — rules decide, LLM explains.
    """
    fhir = build_coverage_eligibility_response_fhir(rule_ids=rule_ids, **kwargs)
    deciding = "rule" if rule_ids else "human"
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.coverage-eligibility-responses.create",
            deciding_agent=deciding,
            rule_ids=rule_ids or [],
            model_invocation_id=model_invocation_id,
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="coverageEligibilityResponse",
                    issue="persist_failed",
                    code=CODE_INVALID_CODE
                    if "Unknown" in str(exc)
                    else CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc

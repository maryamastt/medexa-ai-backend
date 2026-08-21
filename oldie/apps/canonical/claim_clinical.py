"""Slice D — Claim / ClaimResponse write helpers."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.constants import CODE_DOMAIN_RULE, CODE_INVALID_CODE
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.canonical.profiles.claim import build_claim_fhir, build_claim_response_fhir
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


def create_claim(*, tenant_id: UUID, actor: str = "system", **kwargs):
    fhir = build_claim_fhir(**kwargs)
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.claims.create",
            deciding_agent="system",
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="claim",
                    issue="persist_failed",
                    code=CODE_INVALID_CODE
                    if "Unknown" in str(exc)
                    else CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc


def create_claim_response(
    *,
    tenant_id: UUID,
    actor: str = "system",
    rule_ids: list[str] | None = None,
    model_invocation_id: UUID | None = None,
    **kwargs,
):
    fhir = build_claim_response_fhir(rule_ids=rule_ids, **kwargs)
    # HLD: rules decide. If rule_ids present, deciding_agent=rule.
    deciding = "rule" if rule_ids else "human"
    try:
        return _svc().write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.claim-responses.create",
            deciding_agent=deciding,
            rule_ids=rule_ids or [],
            model_invocation_id=model_invocation_id,
        )
    except ValueError as exc:
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="claimResponse",
                    issue="persist_failed",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message=str(exc),
        ) from exc
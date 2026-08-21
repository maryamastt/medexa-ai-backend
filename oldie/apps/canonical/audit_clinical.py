"""Slice G — emit AuditEvent / Provenance FHIR (WP-39 / WP-40)."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.mappers.audit import audit_event_to_api, provenance_to_api
from apps.canonical.profiles.audit import (
    build_audit_event_fhir,
    build_provenance_fhir,
)
from apps.canonical.provenance import DjangoProvenanceWriter
from apps.canonical.quarantine import DjangoQuarantineStore
from apps.canonical.services import CanonicalWriteService, DjangoAuditWriter
from apps.canonical.terminology import MemoryTerminologyService
from apps.canonical.validation.pipeline import Wp41Validator
from apps.canonical.wiring import build_relational_store


def _svc() -> CanonicalWriteService:
    return CanonicalWriteService(
        validator=Wp41Validator(MemoryTerminologyService()),
        store=build_relational_store(),
        quarantine=DjangoQuarantineStore(),
        provenance=DjangoProvenanceWriter(),
        audit=DjangoAuditWriter(),
    )


def project_audit_event(
    *,
    tenant_id: UUID,
    actor: str,
    action: str,
    entity_type: str,
    entity_fhir_id: str,
    detail: str | None = None,
    outcome: str = "0",
    correlation_id: str | None = None,
):
    fhir = build_audit_event_fhir(
        action=action,
        outcome=outcome,
        agent_name=actor,
        entity_type=entity_type,
        entity_fhir_id=entity_fhir_id,
        detail=detail,
        correlation_id=correlation_id,
    )
    stored = _svc().write(
        fhir,
        tenant_id=tenant_id,
        actor=actor,
        source="canonical.audit.project",
        deciding_agent="system",
    )
    return audit_event_to_api(stored)


def project_provenance(
    *,
    tenant_id: UUID,
    actor: str,
    target_type: str,
    target_fhir_id: str,
    source: str,
    deciding_agent: str,
    rule_ids: list[str] | None = None,
    model_invocation_id: UUID | None = None,
):
    fhir = build_provenance_fhir(
        target_type=target_type,
        target_fhir_id=target_fhir_id,
        source=source,
        deciding_agent=deciding_agent,
        rule_ids=rule_ids,
        model_invocation_id=str(model_invocation_id) if model_invocation_id else None,
    )
    stored = _svc().write(
        fhir,
        tenant_id=tenant_id,
        actor=actor,
        source=source,
        deciding_agent=deciding_agent,
        rule_ids=rule_ids or [],
        model_invocation_id=model_invocation_id,
    )
    return provenance_to_api(stored)

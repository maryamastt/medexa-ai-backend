"""Unit of work: validate → quarantine-or-put → provenance → audit (+ FHIR WP-39/40)."""

from __future__ import annotations

from uuid import UUID, uuid4

from apps.canonical.errors import CanonicalValidationError
from apps.canonical.lineage import assert_decision_split
from apps.canonical.ports import (
    AuditWriter,
    CanonicalValidator,
    FhirResource,
    FhirStore,
    ProvenanceWriter,
    QuarantineStore,
)
from apps.canonical.quarantine import redact_for_quarantine

_META_TYPES = frozenset({"AuditEvent", "Provenance"})


class MemoryAuditWriter:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def write(self, *, tenant_id: UUID, action: str, detail: str, actor: str) -> None:
        self.rows.append(
            {
                "tenant_id": tenant_id,
                "action": action,
                "detail": detail,
                "actor": actor,
            }
        )


class DjangoAuditWriter:
    def write(self, *, tenant_id: UUID, action: str, detail: str, actor: str) -> None:
        from apps.accounts.models import Tenant
        from apps.audit.services import log_event

        log_event(
            action=action,
            detail=detail,
            tenant=Tenant.objects.get(pk=tenant_id),
            actor=actor,
        )


class CanonicalWriteService:
    def __init__(
        self,
        *,
        validator: CanonicalValidator,
        store: FhirStore,
        quarantine: QuarantineStore,
        provenance: ProvenanceWriter,
        audit: AuditWriter,
    ) -> None:
        self._validator = validator
        self._store = store
        self._quarantine = quarantine
        self._provenance = provenance
        self._audit = audit

    def _project_fhir_trail(
        self,
        *,
        tenant_id: UUID,
        actor: str,
        action: str,
        outcome: str,
        entity_type: str,
        entity_fhir_id: str,
        detail: str,
        source: str | None = None,
        deciding_agent: str | None = None,
        rule_ids: list[str] | None = None,
        model_invocation_id: UUID | None = None,
        include_provenance: bool = False,
    ) -> None:
        """WP-39/40 FHIR projection via store.put only (no recursive write())."""
        from apps.canonical.profiles.audit import (
            build_audit_event_fhir,
            build_provenance_fhir,
        )

        try:
            self._store.put(
                build_audit_event_fhir(
                    action=action,
                    outcome=outcome,
                    agent_name=actor,
                    entity_type=entity_type,
                    entity_fhir_id=entity_fhir_id,
                    detail=detail,
                ),
                tenant_id=tenant_id,
            )
            if include_provenance and source and deciding_agent:
                self._store.put(
                    build_provenance_fhir(
                        target_type=entity_type,
                        target_fhir_id=entity_fhir_id,
                        source=source,
                        deciding_agent=deciding_agent,
                        rule_ids=rule_ids or [],
                        model_invocation_id=(
                            str(model_invocation_id) if model_invocation_id else None
                        ),
                    ),
                    tenant_id=tenant_id,
                )
        except Exception:
            # Never block the clinical/financial write on trail projection.
            return

    def write(
        self,
        resource: FhirResource,
        *,
        tenant_id: UUID,
        actor: str,
        source: str,
        deciding_agent: str,
        rule_ids: list[str] | None = None,
        model_invocation_id: UUID | None = None,
    ) -> FhirResource:
        rule_ids = list(rule_ids or [])
        resource_type = str(resource.get("resourceType") or "")
        assert_decision_split(
            deciding_agent=deciding_agent,
            rule_ids=rule_ids,
            model_invocation_id=model_invocation_id,
            resource_type=resource_type,
        )

        issues = self._validator.validate(resource)
        if issues:
            self._quarantine.put(
                redact_for_quarantine(resource),
                issues,
                tenant_id=tenant_id,
            )
            self._audit.write(
                tenant_id=tenant_id,
                action="Resource Quarantined",
                detail=f"{resource_type} rejected by WP-41 ({len(issues)} issue(s))",
                actor=actor,
            )
            if resource_type not in _META_TYPES:
                self._project_fhir_trail(
                    tenant_id=tenant_id,
                    actor=actor,
                    action="Resource Quarantined",
                    outcome="8",
                    entity_type=resource_type or "Resource",
                    entity_fhir_id=str(resource.get("id") or "unknown"),
                    detail=f"WP-41 rejected ({len(issues)} issue(s))",
                    include_provenance=False,
                )
            raise CanonicalValidationError(issues=issues)

        from django.db import transaction

        with transaction.atomic():
            stored = self._store.put(resource, tenant_id=tenant_id)
            raw_id = stored.get("id") or uuid4()
            try:
                resource_uuid = UUID(str(raw_id))
            except ValueError:
                resource_uuid = uuid4()

            self._provenance.record(
                tenant_id=tenant_id,
                resource_type=resource_type,
                resource_id=resource_uuid,
                source=source,
                deciding_agent=deciding_agent,
                rule_ids=rule_ids,
                model_invocation_id=model_invocation_id,
            )
            self._audit.write(
                tenant_id=tenant_id,
                action="Canonical Put",
                detail=f"{resource_type}/{stored.get('id')}",
                actor=actor,
            )
            if resource_type not in _META_TYPES:
                self._project_fhir_trail(
                    tenant_id=tenant_id,
                    actor=actor,
                    action="Canonical Put",
                    outcome="0",
                    entity_type=resource_type,
                    entity_fhir_id=str(stored.get("id")),
                    detail=f"{resource_type}/{stored.get('id')}",
                    source=source,
                    deciding_agent=deciding_agent,
                    rule_ids=rule_ids,
                    model_invocation_id=model_invocation_id,
                    include_provenance=True,
                )
        return stored

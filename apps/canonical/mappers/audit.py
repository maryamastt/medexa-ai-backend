"""WP-39/40 AuditEvent + Provenance ↔ store tags ↔ API projection."""

from __future__ import annotations

from typing import Any, Mapping
from uuid import UUID

from apps.canonical.ports import FhirResource


def _ext(resource: Mapping[str, Any], suffix: str) -> Any:
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return ext.get("valueString")
    return None


def put_audit_event_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Project FHIR AuditEvent onto the store door.
    DjangoAuditWriter already appends the audit trail row.
    """
    fhir_id = str(resource.get("id") or "")
    entity = (resource.get("entity") or [{}])[0]
    what = (entity.get("what") or {}) if isinstance(entity, dict) else {}
    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = fhir_id
    out["_display_id"] = f"AUD-{fhir_id[:8].upper()}"
    out["_medexa_action"] = _ext(resource, "medexa-action") or resource.get("action")
    out["_entity_ref"] = what.get("reference")
    _ = tenant_id
    return out


def put_provenance_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Project FHIR Provenance onto the store door.
    DjangoProvenanceWriter already persists lineage rows.
    """
    fhir_id = str(resource.get("id") or "")
    target = (resource.get("target") or [{}])[0]
    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = fhir_id
    out["_display_id"] = f"PROV-{fhir_id[:8].upper()}"
    out["_target"] = target.get("reference") if isinstance(target, dict) else None
    out["_deciding_agent"] = _ext(resource, "deciding-agent")
    out["_source"] = _ext(resource, "source")
    _ = tenant_id
    return out


def audit_event_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "AuditEvent",
        "fhirId": f"AuditEvent/{resource_or_meta.get('id')}",
        "action": resource_or_meta.get("_medexa_action"),
        "outcome": resource_or_meta.get("outcome"),
        "recorded": resource_or_meta.get("recorded"),
        "entity": resource_or_meta.get("_entity_ref"),
        "detail": _ext(resource_or_meta, "audit-detail"),
        "correlationId": _ext(resource_or_meta, "correlation-id"),
    }


def provenance_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    rule_ids: list[str] = []
    model_id = None
    for agent in resource_or_meta.get("agent") or []:
        if not isinstance(agent, dict):
            continue
        for ext in agent.get("extension") or []:
            if not isinstance(ext, dict):
                continue
            url = str(ext.get("url", ""))
            if url.endswith("rule-ids"):
                rule_ids = [
                    x for x in str(ext.get("valueString") or "").split(",") if x
                ]
            if url.endswith("model-invocation-id"):
                model_id = ext.get("valueString")
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "Provenance",
        "fhirId": f"Provenance/{resource_or_meta.get('id')}",
        "target": resource_or_meta.get("_target"),
        "decidingAgent": resource_or_meta.get("_deciding_agent"),
        "source": resource_or_meta.get("_source"),
        "ruleIds": rule_ids,
        "modelInvocationId": model_id,
        "recorded": resource_or_meta.get("recorded"),
    }

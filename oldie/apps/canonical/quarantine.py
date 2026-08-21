from __future__ import annotations

from typing import Any, Mapping
from uuid import UUID

from apps.canonical.constants import PHI_PATH_MARKERS, PROFILE_VERSION
from apps.canonical.errors import Issue
from apps.canonical.ports import FhirResource


def redact_for_quarantine(resource: Mapping[str, Any]) -> dict[str, Any]:
    """Drop identifier values so the holding room is not a second PHI store."""

    def walk(node: Any, path: str) -> Any:
        if isinstance(node, Mapping):
            out = {}
            for key, child in node.items():
                child_path = f"{path}.{key}" if path else key
                lowered = child_path.lower()
                if key in {"value", "text"} and any(m in lowered for m in PHI_PATH_MARKERS):
                    out[key] = "[REDACTED]"
                else:
                    out[key] = walk(child, child_path)
            return out
        if isinstance(node, list):
            return [walk(child, f"{path}[{i}]") for i, child in enumerate(node)]
        return node

    return walk(dict(resource), "")


class MemoryQuarantineStore:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def put(self, resource: FhirResource, issues: list[Issue], *, tenant_id: UUID) -> None:
        self.rows.append(
            {
                "tenant_id": tenant_id,
                "resource_type": resource.get("resourceType"),
                "issues": [
                    {"path": i.path, "issue": i.issue, "code": i.code} for i in issues
                ],
                "payload": redact_for_quarantine(resource),
                "profile_version": PROFILE_VERSION,
            }
        )


class DjangoQuarantineStore:
    def put(self, resource: FhirResource, issues: list[Issue], *, tenant_id: UUID) -> None:
        from apps.canonical.models import QuarantinedResource

        QuarantinedResource.objects.create(
            tenant_id=tenant_id,
            resource_type=str(resource.get("resourceType") or "Unknown"),
            issues=[{"path": i.path, "issue": i.issue, "code": i.code} for i in issues],
            payload=redact_for_quarantine(resource),
            profile_version=PROFILE_VERSION,
        )
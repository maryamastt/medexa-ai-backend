from __future__ import annotations

from typing import Any, Mapping
from uuid import UUID, uuid4

from apps.canonical.ports import FhirResource


class MemoryFhirStore:
    """In-process store for tests. Proves the port without Postgres or HAPI."""

    def __init__(self) -> None:
        self._rows: dict[tuple[UUID, str, str], dict[str, Any]] = {}

    def put(self, resource: FhirResource, *, tenant_id: UUID) -> FhirResource:
        data = dict(resource)
        fhir_id = data.get("id") or str(uuid4())
        data["id"] = fhir_id
        self._rows[(tenant_id, str(data["resourceType"]), str(fhir_id))] = data
        return data

    def get(self, resource_type: str, fhir_id: str, *, tenant_id: UUID) -> FhirResource | None:
        return self._rows.get((tenant_id, resource_type, fhir_id))

    def search(
        self,
        resource_type: str,
        *,
        tenant_id: UUID,
        filters: Mapping[str, Any] | None = None,
    ) -> list[FhirResource]:
        return [
            row
            for (tid, rtype, _fid), row in self._rows.items()
            if tid == tenant_id and rtype == resource_type
        ]
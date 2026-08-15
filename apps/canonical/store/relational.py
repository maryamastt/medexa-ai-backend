"""Postgres adapter. Slice A: no clinical mappers yet — register in B+."""

from __future__ import annotations

from typing import Any, Callable, Mapping
from uuid import UUID

from apps.canonical.ports import FhirResource

RowMapper = Callable[[FhirResource, UUID], FhirResource]


class RelationalFhirStore:
    def __init__(self) -> None:
        self._put: dict[str, RowMapper] = {}

    def register(self, resource_type: str, mapper: RowMapper) -> None:
        self._put[resource_type] = mapper

    def put(self, resource: FhirResource, *, tenant_id: UUID) -> FhirResource:
        rtype = str(resource.get("resourceType") or "")
        mapper = self._put.get(rtype)
        if mapper is None:
            raise NotImplementedError(
                f"No relational mapper for {rtype!r}. Slice B registers Patient/Coverage."
            )
        return mapper(resource, tenant_id)

    def get(self, resource_type: str, fhir_id: str, *, tenant_id: UUID) -> FhirResource | None:
        raise NotImplementedError("Slice B registers getters.")

    def search(
        self,
        resource_type: str,
        *,
        tenant_id: UUID,
        filters: Mapping[str, Any] | None = None,
    ) -> list[FhirResource]:
        raise NotImplementedError("Slice B registers search.")
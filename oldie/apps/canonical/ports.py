"""Ports (hexagonal). Domain depends on these, never on Django HTTP or HAPI."""

from __future__ import annotations

from typing import Any, Mapping, Protocol, runtime_checkable
from uuid import UUID

from apps.canonical.errors import Issue


FhirResource = Mapping[str, Any]


@runtime_checkable
class FhirStore(Protocol):
    """HLD FHIRStore. Postgres now; HAPI later — same methods."""

    def put(self, resource: FhirResource, *, tenant_id: UUID) -> FhirResource: ...

    def get(self, resource_type: str, fhir_id: str, *, tenant_id: UUID) -> FhirResource | None: ...

    def search(
        self,
        resource_type: str,
        *,
        tenant_id: UUID,
        filters: Mapping[str, Any] | None = None,
    ) -> list[FhirResource]: ...


@runtime_checkable
class IdentifierService(Protocol):
    def tokenize(self, *, tenant_id: str, id_type: str, value: str) -> Mapping[str, str]: ...

    def lookup_hash(self, value: str) -> str: ...

    def mask(self, id_type: str, value: str) -> str: ...


@runtime_checkable
class TerminologyService(Protocol):
    def is_bound(self, system: str, code: str) -> bool: ...

    def display(self, system: str, code: str) -> str | None: ...


@runtime_checkable
class CanonicalValidator(Protocol):
    def validate(self, resource: FhirResource) -> list[Issue]: ...


@runtime_checkable
class QuarantineStore(Protocol):
    def put(
        self,
        resource: FhirResource,
        issues: list[Issue],
        *,
        tenant_id: UUID,
    ) -> None: ...


@runtime_checkable
class ProvenanceWriter(Protocol):
    def record(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        resource_id: UUID,
        source: str,
        deciding_agent: str,
        rule_ids: list[str],
        model_invocation_id: UUID | None,
    ) -> None: ...


@runtime_checkable
class AuditWriter(Protocol):
    def write(
        self,
        *,
        tenant_id: UUID,
        action: str,
        detail: str,
        actor: str,
    ) -> None: ...
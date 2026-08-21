"""WP-41: fail-closed chain. Invalid resource never reaches FhirStore.put."""

from __future__ import annotations

from apps.canonical.errors import Issue
from apps.canonical.ports import FhirResource, TerminologyService
from apps.canonical.validation.invariants import INVARIANTS


class Wp41Validator:
    def __init__(self, terminology: TerminologyService | None = None) -> None:
        self._terminology = terminology

    def validate(self, resource: FhirResource) -> list[Issue]:
        issues: list[Issue] = []
        if not hasattr(resource, "get"):
            return [Issue(path="$", issue="not_an_object")]
        if not resource.get("resourceType"):
            issues.append(Issue(path="resourceType", issue="required"))
        for invariant in INVARIANTS:
            issues.extend(invariant(resource, self._terminology))
        return issues

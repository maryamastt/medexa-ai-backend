"""
Structured validation diagnostics for WP-41.

Every rejection carries a field-level path so a caller (mapper, API view,
agent) can report exactly what was wrong instead of a generic failure —
required by MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §13: "invalid
resources fail with field-level diagnostics."
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class FieldError:
    path: str
    message: str
    code: str = "invalid"


@dataclass
class ValidationResult:
    resource_type: str
    profile_version: str | None
    errors: list[FieldError] = field(default_factory=list)

    @property
    def valid(self) -> bool:
        return not self.errors

    def raise_if_invalid(self) -> None:
        if not self.valid:
            raise GroupDValidationError(self)

    def as_dict(self) -> dict:
        return {
            "resourceType": self.resource_type,
            "profileVersion": self.profile_version,
            "valid": self.valid,
            "errors": [
                {"path": e.path, "message": e.message, "code": e.code}
                for e in self.errors
            ],
        }


class GroupDValidationError(Exception):
    """
    Raised to enforce the WP-41 quarantine/rejection path: invalid canonical
    resources must not silently persist.
    """

    def __init__(self, result: ValidationResult):
        self.result = result
        summary = "; ".join(f"{e.path}: {e.message}" for e in result.errors)
        super().__init__(
            f"{result.resource_type} failed Group D validation: {summary}"
        )

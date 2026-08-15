"""API Spec §3.11 error envelope — no PHI in details.value."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from apps.canonical.constants import (
    CODE_VALIDATION_FAILED,
    PHI_PATH_MARKERS,
)


def _is_phi_path(path: str) -> bool:
    lowered = path.lower()
    return any(marker in lowered for marker in PHI_PATH_MARKERS)


@dataclass(frozen=True, slots=True)
class Issue:
    """One field-level problem (API Spec details[])."""

    path: str
    issue: str
    code: str = CODE_VALIDATION_FAILED
    value: Any = None
    http_status: int = 400

    def public_value(self) -> Any:
        if self.value is None or _is_phi_path(self.path):
            return None
        return self.value


@dataclass
class CanonicalValidationError(Exception):
    """Raised when WP-41 rejects a resource. Never persist the live row."""

    issues: list[Issue] = field(default_factory=list)
    message: str = "One or more fields failed validation."

    def http_status(self) -> int:
        if not self.issues:
            return 400
        return max(item.http_status for item in self.issues)

    def primary_code(self) -> str:
        if not self.issues:
            return CODE_VALIDATION_FAILED
        return self.issues[0].code

    def to_api_error(self, correlation_id: str) -> dict[str, Any]:
        code = self.primary_code()
        return {
            "error": {
                "code": code,
                "message": self.message,
                "details": [
                    {
                        "field": item.path,
                        "issue": item.issue,
                        **(
                            {"value": item.public_value()}
                            if item.public_value() is not None
                            else {}
                        ),
                    }
                    for item in self.issues
                ],
                "correlationId": correlation_id,
                "documentationUrl": f"https://docs.medexa.example/errors/{code}",
            }
        }
"""
Terminology binding checks (WP-41).

Profiles declare `medexa.terminologyBindings`: a list of
{"path", "system", "codes"} describing which dotted-path element must be one
of a fixed code list from a given system (e.g. Patient.gender against HL7
administrative-gender). This intentionally only checks the fixed/enumerated
bindings Group D controls — it is not a general external terminology server
call, and is distinct from outbound BRVR/eClaim conformance (WP-72/WP-52).
"""
from __future__ import annotations

from typing import Any

from apps.group_d.validation.errors import FieldError


def _get_path(resource: dict, path: str) -> Any:
    current: Any = resource
    for part in path.split("."):
        if isinstance(current, dict):
            current = current.get(part)
        elif isinstance(current, list):
            return [
                item.get(part) if isinstance(item, dict) else None
                for item in current
            ]
        else:
            return None
    return current


def validate_terminology(resource: dict, profile: dict) -> list[FieldError]:
    errors: list[FieldError] = []
    bindings = profile.get("medexa", {}).get("terminologyBindings", [])
    for binding in bindings:
        path = binding["path"]
        allowed_codes = set(binding.get("codes", []))
        required = binding.get("required", False)
        value = _get_path(resource, path)
        values = value if isinstance(value, list) else [value]
        for v in values:
            if v is None:
                if required:
                    errors.append(
                        FieldError(
                            path=path,
                            message=f"Required terminology-bound element '{path}' is missing.",
                            code="required",
                        )
                    )
                continue
            if allowed_codes and v not in allowed_codes:
                errors.append(
                    FieldError(
                        path=path,
                        message=(
                            f"'{v}' is not a valid code for {path} "
                            f"(system={binding.get('system')}); expected one of {sorted(allowed_codes)}."
                        ),
                        code="code-invalid",
                    )
                )
    return errors

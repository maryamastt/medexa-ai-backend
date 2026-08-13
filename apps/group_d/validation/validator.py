"""
WP-41 — canonical-store FHIR-shape validation engine.

Orchestrates, in order, for a resource dict against its registered profile:
  1. resource structure / required elements / cardinality (Pydantic type)
  2. terminology bindings
  3. referential integrity (if a resolver is supplied)
  4. resource-specific invariants

This is Group D's *internal* shape validation — distinct from WP-72/WP-52
outbound BRVR/eClaim conformance, which happens at the adapter edge, not here.
"""
from __future__ import annotations

from pydantic import ValidationError as PydanticValidationError

from apps.group_d.validation.errors import FieldError, ValidationResult
from apps.group_d.validation.references import ReferenceResolver, validate_references
from apps.group_d.validation.registry import registry
from apps.group_d.validation.terminology import validate_terminology


def validate_resource(
    resource: dict,
    resource_type: str,
    *,
    version: str | None = None,
    reference_resolver: ReferenceResolver | None = None,
) -> ValidationResult:
    registered = registry.get(resource_type, version)
    if registered is None:
        return ValidationResult(
            resource_type=resource_type,
            profile_version=version,
            errors=[
                FieldError(
                    path="$",
                    message=(
                        f"No Group D profile registered for resourceType="
                        f"'{resource_type}' version={version!r}."
                    ),
                    code="profile-not-registered",
                )
            ],
        )

    result = ValidationResult(
        resource_type=resource_type, profile_version=registered.version
    )

    try:
        registered.pydantic_type.model_validate(resource)
    except PydanticValidationError as exc:
        for err in exc.errors():
            path = ".".join(str(p) for p in err["loc"]) or "$"
            result.errors.append(
                FieldError(path=path, message=err["msg"], code=err["type"])
            )
        # Structural failures make terminology/reference/invariant checks
        # unreliable (fields may be entirely absent) — stop here.
        return result

    result.errors.extend(validate_terminology(resource, registered.profile))
    result.errors.extend(
        validate_references(resource, registered.profile, reference_resolver)
    )
    for invariant in registered.invariants:
        result.errors.extend(invariant(resource))

    return result


def validate_or_raise(
    resource: dict,
    resource_type: str,
    *,
    version: str | None = None,
    reference_resolver: ReferenceResolver | None = None,
) -> ValidationResult:
    """Enforces the WP-41 quarantine path: raises instead of returning invalid."""
    result = validate_resource(
        resource,
        resource_type,
        version=version,
        reference_resolver=reference_resolver,
    )
    result.raise_if_invalid()
    return result

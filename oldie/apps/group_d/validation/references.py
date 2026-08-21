"""
Referential integrity checks (WP-41).

Profiles declare `medexa.references`: a list of
{"path", "resourceType", "required"} describing which dotted-path Reference
element(s) must resolve to a row in the Chapter 3 relational schema. A
resolver callback is injected by the caller (mapper/service) since Group D's
validation layer itself has no DB session opinion — it just enforces that,
if a resolver is supplied, referenced rows actually exist.

Supports both FHIR reference styles:
- literal: {"reference": "Patient/<id>"}
- logical: {"identifier": {"system": ..., "value": ...}} — used for payor/tpa,
  which have no canonical Group D resource type with a stable id.

Reference: MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §13 (referential
integrity is a required WP-41 check).
"""
from __future__ import annotations

from typing import Any, Callable

from apps.group_d.validation.errors import FieldError

ReferenceResolver = Callable[[str | None, dict], bool]
"""(resourceType, reference_node) -> exists. reference_node has "reference"
and/or "identifier", matching the FHIR Reference datatype."""


def _get_path(resource: dict, path: str) -> Any:
    current: Any = resource
    for part in path.split("."):
        if isinstance(current, dict):
            current = current.get(part)
        else:
            return None
    return current


def _is_populated(node: Any) -> bool:
    return isinstance(node, dict) and bool(node.get("reference") or node.get("identifier"))


def validate_references(
    resource: dict,
    profile: dict,
    resolver: ReferenceResolver | None = None,
) -> list[FieldError]:
    errors: list[FieldError] = []
    ref_specs = profile.get("medexa", {}).get("references", [])
    for spec in ref_specs:
        path = spec["path"]
        required = spec.get("required", False)
        target_type = spec.get("resourceType")
        node = _get_path(resource, path)
        # A path may point at a single Reference (e.g. Coverage.beneficiary)
        # or a list of References (e.g. Coverage.payor[]) — normalize both.
        candidates = node if isinstance(node, list) else [node]
        populated = [c for c in candidates if _is_populated(c)]

        if not populated:
            if required:
                errors.append(
                    FieldError(
                        path=path,
                        message=f"Required reference '{path}' to {target_type} is missing.",
                        code="required",
                    )
                )
            continue
        if resolver is None:
            continue
        for candidate in populated:
            # A candidate's own `.type` (e.g. distinguishing a payor entry
            # that is actually a TPA) takes precedence over the profile's
            # blanket resourceType for the path.
            effective_type = candidate.get("type") or target_type
            if not resolver(effective_type, candidate):
                label = candidate.get("reference") or candidate.get("identifier", {}).get("value")
                errors.append(
                    FieldError(
                        path=path,
                        message=f"Reference '{label}' does not resolve to an existing {effective_type}.",
                        code="reference-not-found",
                    )
                )
    return errors

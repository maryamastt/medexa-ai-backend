"""
Generic Django-ORM-backed reference resolver factory for WP-41 referential
integrity checks (apps/group_d/validation/references.py).

Not resource-specific: each mapper/test supplies the {resourceType: Model}
map relevant to the resource being validated (e.g. Coverage needs "Patient"
and "Payer"; Claim will need more). Kept separate from references.py so that
module stays free of Django imports.
"""
from __future__ import annotations

from typing import Callable


def make_orm_resolver(
    model_map: dict[str, type],
    *,
    identifier_lookup_field: dict[str, str] | None = None,
) -> Callable[[str | None, dict], bool]:
    """
    Builds a resolver usable as `validate_resource(..., reference_resolver=...)`.

    - Literal references ("Type/<pk>") are checked against the model's
      primary key.
    - Logical references ({"identifier": {"system", "value"}}) are checked
      against `identifier_lookup_field[resourceType]` (default: "pk") — e.g.
      Payer's natural key is `payer_code`, not its UUID pk.

    Resource types with no entry in `model_map` are treated as "cannot
    verify" and are not blocked — WP-41 checks what it has a resolver for.
    """
    identifier_lookup_field = identifier_lookup_field or {}

    def resolver(resource_type: str | None, node: dict) -> bool:
        model = model_map.get(resource_type) if resource_type else None
        if model is None:
            return True

        reference = node.get("reference")
        if reference:
            pk = reference.rsplit("/", 1)[-1]
            return model.objects.filter(pk=pk).exists()

        identifier = node.get("identifier") or {}
        value = identifier.get("value")
        if value:
            field = identifier_lookup_field.get(resource_type, "pk")
            return model.objects.filter(**{field: value}).exists()

        return True

    return resolver

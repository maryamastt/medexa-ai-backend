"""
WP-37 — canonical FHIR R4 Condition type.

Maps 1:1 conceptually to the `diagnosis` table (LLD §3.3.3), linked to the
case and optionally the encounter. FHIR core Condition has no
principal/secondary ranking element (that lives on the Claim resource's
`diagnosis[].type` in WP-35) — `type`/`ordinal` are carried here as
extensions so the standalone Condition resource still round-trips the full
`diagnosis` row; WP-35's Claim assembly can read either the DB row directly
or these extensions when building `diagnosis[].type`.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/condition.json) on any breaking shape change.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field

from apps.group_d.types.base import (
    CanonicalResourceMixin,
    CodeableConcept,
    Extension,
    Identifier,
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-condition"
PROFILE_VERSION = "1.0.0"


class FhirCondition(CanonicalResourceMixin):
    resourceType: Literal["Condition"] = "Condition"
    identifier: list[Identifier] = Field(default_factory=list)
    clinicalStatus: CodeableConcept | None = None  # noqa: N815
    category: list[CodeableConcept] = Field(default_factory=list)
    code: CodeableConcept
    subject: Reference
    encounter: Reference | None = None
    extension: list[Extension] = Field(default_factory=list)

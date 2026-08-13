"""
WP-37 — canonical FHIR R4 Procedure type.

Maps 1:1 conceptually to the `service_line` table (LLD §3.3.3, §3.3.18). The
LLD distinguishes `service_order` (ordered/performed service, owned by
Clinical Front Door) from `service_line` (the billed line) — this resource
mirrors the latter, since that is what WP-37 names as the Procedure source.

FHIR core Procedure has no billing-amount / quantity / auth-workflow
elements (those are Claim.item concerns in FHIR's own model), but the
`service_line` row carries them, so they are round-tripped here as Medexa
extensions rather than silently dropped.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/procedure.json) on any breaking shape change.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field

from apps.group_d.types.base import (
    CanonicalResourceMixin,
    CodeableConcept,
    Extension,
    FhirBaseModel,
    Identifier,
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-procedure"
PROFILE_VERSION = "1.0.0"

ProcedureStatus = Literal[
    "preparation", "in-progress", "not-done", "on-hold",
    "stopped", "completed", "entered-in-error", "unknown",
]


class ProcedurePerformer(FhirBaseModel):
    actor: Reference


class FhirProcedure(CanonicalResourceMixin):
    resourceType: Literal["Procedure"] = "Procedure"
    # LLD is silent on service_line lifecycle status; a billed line is
    # treated as already performed, so "completed" is the Medexa default —
    # not an HL7-mandated value.
    status: ProcedureStatus = "completed"
    identifier: list[Identifier] = Field(default_factory=list)
    code: CodeableConcept
    subject: Reference
    encounter: Reference | None = None
    performer: list[ProcedurePerformer] = Field(default_factory=list)
    extension: list[Extension] = Field(default_factory=list)

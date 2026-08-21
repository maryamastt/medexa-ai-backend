"""
WP-37 — canonical FHIR R4 Encounter type.

Maps 1:1 conceptually to the `encounter` table (LLD §3.3.3). `facility_id`
and `clinician_id` are free-text operational ids with no canonical
Organization/Practitioner resource in Group D yet, so they are carried as
logical references (identifier-based, no dereferenceable `.reference`) —
same pattern as Coverage's payor/tpa.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/encounter.json) on any breaking shape change.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field

from apps.group_d.types.base import (
    CanonicalResourceMixin,
    CodeableConcept,
    Coding,
    Extension,
    FhirBaseModel,
    Identifier,
    Period,
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-encounter"
PROFILE_VERSION = "1.0.0"

EncounterStatus = Literal[
    "planned", "arrived", "triaged", "in-progress", "onleave",
    "finished", "cancelled", "entered-in-error", "unknown",
]


class EncounterParticipant(FhirBaseModel):
    type: list[CodeableConcept] = Field(default_factory=list)
    individual: Reference | None = None


class FhirEncounter(CanonicalResourceMixin):
    resourceType: Literal["Encounter"] = "Encounter"
    identifier: list[Identifier] = Field(default_factory=list)
    status: EncounterStatus = "finished"
    class_: Coding = Field(alias="class")
    type: list[CodeableConcept] = Field(default_factory=list)
    subject: Reference
    participant: list[EncounterParticipant] = Field(default_factory=list)
    period: Period | None = None
    reasonCode: list[CodeableConcept] = Field(default_factory=list)  # noqa: N815
    serviceProvider: Reference | None = None  # noqa: N815
    extension: list[Extension] = Field(default_factory=list)

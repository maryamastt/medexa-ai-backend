"""
WP-32 — canonical FHIR R4 Patient type.

Maps 1:1 conceptually to the `patient` table (LLD §3.3.2). Canonical content
per MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §4: identifiers (Emirates ID,
MRN, passport), name, gender, birth date, contact, city, nationality.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/patient.json) on any breaking shape change; WP-41's
registry keys validation off this version.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field

from apps.group_d.types.base import (
    Address,
    CanonicalResourceMixin,
    ContactPoint,
    Extension,
    HumanName,
    Identifier,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-patient"
PROFILE_VERSION = "1.0.0"


class FhirPatient(CanonicalResourceMixin):
    resourceType: Literal["Patient"] = "Patient"
    identifier: list[Identifier] = Field(default_factory=list)
    active: bool = True
    name: list[HumanName] = Field(default_factory=list)
    telecom: list[ContactPoint] = Field(default_factory=list)
    gender: Literal["male", "female", "other", "unknown"] | None = None
    birthDate: str | None = None  # noqa: N815 - FHIR wire field name
    address: list[Address] = Field(default_factory=list)
    extension: list[Extension] = Field(default_factory=list)

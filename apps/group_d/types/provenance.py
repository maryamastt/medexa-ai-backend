"""
WP-40 — canonical FHIR R4 Provenance type.

Maps 1:1 conceptually to the `provenance` table (LLD §3.3.14) — records how
a given Group D resource (`resource_type`/`resource_id`) came to exist
(agent action, source system, model invocation, rules cited). Read-only
(`to_fhir` only) for the same reason as AuditEvent: nothing in the LLD/API
Specification receives an inbound Provenance to reconstruct this row.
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

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-provenance"
PROFILE_VERSION = "1.0.0"


class ProvenanceAgent(FhirBaseModel):
    type: CodeableConcept | None = None
    who: Reference


class FhirProvenance(CanonicalResourceMixin):
    resourceType: Literal["Provenance"] = "Provenance"
    identifier: list[Identifier] = Field(default_factory=list)
    target: list[Reference] = Field(default_factory=list)
    recorded: str
    agent: list[ProvenanceAgent] = Field(default_factory=list)
    extension: list[Extension] = Field(default_factory=list)

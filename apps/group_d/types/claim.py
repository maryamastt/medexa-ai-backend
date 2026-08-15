"""
WP-35 — canonical FHIR R4 Claim type.

The composite resource: `case` + patient + coverage + encounter +
diagnosis[] + service_line[] + activity_observation[], per the reference
doc's WP-35 definition. Assembled *read-only* from the WP-32/33/37 resources
already built — Claim does not own a reverse (FHIR -> DB) mapper because
nothing in the LLD/API Specification receives an inbound FHIR Claim to
reconstruct a `case` aggregate from; case creation is owned by the
intake/workflow agents (Groups A-C), and outbound submission (Group H)
consumes this shape, it does not produce it.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/claim.json) on any breaking shape change.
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
    Money,
    Period,
    Quantity,
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-claim"
PROFILE_VERSION = "1.0.0"

ClaimStatus = Literal["active", "cancelled", "draft", "entered-in-error"]
ClaimUse = Literal["claim", "preauthorization", "predetermination"]


class ClaimDiagnosis(FhirBaseModel):
    sequence: int
    diagnosisReference: Reference  # noqa: N815 - FHIR wire field name
    type: list[CodeableConcept] = Field(default_factory=list)


class ClaimProcedure(FhirBaseModel):
    sequence: int
    procedureReference: Reference  # noqa: N815 - FHIR wire field name


class ClaimInsurance(FhirBaseModel):
    sequence: int
    focal: bool
    coverage: Reference


class ClaimSupportingInfo(FhirBaseModel):
    sequence: int
    category: CodeableConcept
    code: CodeableConcept | None = None
    valueString: str | None = None  # noqa: N815 - FHIR wire field name


class ClaimItem(FhirBaseModel):
    sequence: int
    productOrService: CodeableConcept  # noqa: N815 - FHIR wire field name
    diagnosisSequence: list[int] = Field(default_factory=list)  # noqa: N815
    procedureSequence: list[int] = Field(default_factory=list)  # noqa: N815
    informationSequence: list[int] = Field(default_factory=list)  # noqa: N815
    encounter: list[Reference] = Field(default_factory=list)
    quantity: Quantity | None = None
    unitPrice: Money | None = None  # noqa: N815 - FHIR wire field name
    net: Money | None = None


class FhirClaim(CanonicalResourceMixin):
    resourceType: Literal["Claim"] = "Claim"
    identifier: list[Identifier] = Field(default_factory=list)
    status: ClaimStatus = "active"
    type: CodeableConcept
    use: ClaimUse = "claim"
    patient: Reference
    created: str
    insurer: Reference | None = None
    billablePeriod: Period | None = None  # noqa: N815 - FHIR wire field name
    total: Money | None = None
    diagnosis: list[ClaimDiagnosis] = Field(default_factory=list)
    procedure: list[ClaimProcedure] = Field(default_factory=list)
    insurance: list[ClaimInsurance] = Field(default_factory=list)
    supportingInfo: list[ClaimSupportingInfo] = Field(default_factory=list)  # noqa: N815
    item: list[ClaimItem] = Field(default_factory=list)
    extension: list[Extension] = Field(default_factory=list)

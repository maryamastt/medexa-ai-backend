"""
WP-33 — canonical FHIR R4 Coverage type.

Maps 1:1 conceptually to the `coverage` table (LLD §3.3.2), with payer/tpa
resolved via `payer` / `tpa` (LLD §3.3.13). Canonical content per
MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §5: payer, plan/package, member
number, policy number, subscriber/beneficiary relationship, validity period,
and the LLD §3.9.3 Person.Register.Member policy attributes.

Person.Register.Member fields with no FHIR R4 Coverage core equivalent
(contract, package_name, policy_start_date, renewal_date, expiry_date,
gross_premium_aed, policy_holder, company_id) are carried as Medexa
extensions rather than forced into ill-fitting core elements — see
mappers/coverage_mapper.py for the exact extension URLs.

Versioned: bump PROFILE_VERSION (and mirror it in
apps/group_d/profiles/coverage.json) on any breaking shape change.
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
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-coverage"
PROFILE_VERSION = "1.0.0"


class CoverageClass(FhirBaseModel):
    type: CodeableConcept
    value: str
    name: str | None = None


class CoverageCostToBeneficiary(FhirBaseModel):
    type: CodeableConcept | None = None
    valueMoney: Money | None = None  # noqa: N815 - FHIR wire field name


class FhirCoverage(CanonicalResourceMixin):
    resourceType: Literal["Coverage"] = "Coverage"
    identifier: list[Identifier] = Field(default_factory=list)
    status: Literal["active", "cancelled", "draft", "entered-in-error"] = "active"
    type: CodeableConcept | None = None
    subscriber: Reference | None = None
    subscriberId: str | None = None  # noqa: N815 - FHIR wire field name
    beneficiary: Reference
    relationship: CodeableConcept | None = None
    period: Period | None = None
    payor: list[Reference] = Field(default_factory=list)
    class_: list[CoverageClass] = Field(default_factory=list, alias="class")
    costToBeneficiary: list[CoverageCostToBeneficiary] = Field(  # noqa: N815
        default_factory=list
    )
    extension: list[Extension] = Field(default_factory=list)

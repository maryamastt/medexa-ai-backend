"""
Shared FHIR R4 datatype building blocks used by every Group D canonical
resource type (WP-32...WP-40).

These are Pydantic v2 models, not Django ORM models — they never touch the
database directly. Mappers (apps/group_d/mappers/*) translate between these
and the existing Chapter 3 relational tables.

Repo-wide note: the four official Medexa documents specify "versioned
TypeScript type" as the Group D deliverable. This backend is Django/Python,
so canonical types are implemented as versioned Pydantic models instead; the
JSON Schema profile in apps/group_d/profiles/ is the cross-language contract
a TypeScript (or any other) client can codegen against. See
apps/group_d/README.md.
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class FhirBaseModel(BaseModel):
    """Base for all Group D canonical types: strict, JSON-mode aliasing."""

    model_config = ConfigDict(
        extra="forbid",
        populate_by_name=True,
        str_strip_whitespace=True,
    )


class Coding(FhirBaseModel):
    system: str | None = None
    code: str | None = None
    display: str | None = None


class CodeableConcept(FhirBaseModel):
    coding: list[Coding] = Field(default_factory=list)
    text: str | None = None


class Identifier(FhirBaseModel):
    use: Literal["usual", "official", "temp", "secondary", "old"] | None = None
    type: CodeableConcept | None = None
    system: str | None = None
    value: str | None = None


class HumanName(FhirBaseModel):
    use: Literal["usual", "official", "temp", "nickname", "old", "maiden"] | None = None
    text: str | None = None
    family: str | None = None
    given: list[str] = Field(default_factory=list)


class ContactPoint(FhirBaseModel):
    system: Literal["phone", "fax", "email", "pager", "url", "sms", "other"]
    value: str
    use: Literal["home", "work", "temp", "old", "mobile"] | None = None


class Address(FhirBaseModel):
    use: Literal["home", "work", "temp", "old", "billing"] | None = None
    city: str | None = None
    country: str | None = None


class Reference(FhirBaseModel):
    reference: str | None = None
    type: str | None = None
    identifier: Identifier | None = None
    display: str | None = None


class Period(FhirBaseModel):
    start: str | None = None
    end: str | None = None


class Money(FhirBaseModel):
    value: float
    currency: str = "AED"


class Quantity(FhirBaseModel):
    value: float
    unit: str | None = None


class Extension(FhirBaseModel):
    url: str
    valueCodeableConcept: CodeableConcept | None = None
    valueString: str | None = None
    valueBoolean: bool | None = None
    valueDate: str | None = None
    valueDecimal: float | None = None
    valueIdentifier: Identifier | None = None
    valueMoney: Money | None = None  # noqa: N815 - FHIR wire field name


class Meta(FhirBaseModel):
    """Resource meta — carries the Medexa profile URL + semver used by WP-41."""

    versionId: str | None = None
    profile: list[str] = Field(default_factory=list)
    tag: list[Coding] = Field(default_factory=list)


class CanonicalResourceMixin(FhirBaseModel):
    """Common envelope fields every Group D resource type carries."""

    resourceType: str
    id: str | None = None
    meta: Meta | None = None


def dump(model: FhirBaseModel) -> dict[str, Any]:
    """Canonical JSON-mode dict: drops None fields, matches wire format."""
    return model.model_dump(mode="json", exclude_none=True, by_alias=True)

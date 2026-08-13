"""
WP-39 — canonical FHIR R4 AuditEvent type.

Maps 1:1 conceptually to the append-only, hash-chained `audit_event` table
(LLD §3.3.14). Read-only (`to_fhir` only, see audit_event_mapper.py
docstring) — the row is immutable at the DB layer (trigger-enforced hash
chain; the Django model's save()/delete() also refuse mutation), so there is
nothing for a FHIR->DB direction to write back.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field

from apps.group_d.types.base import (
    CanonicalResourceMixin,
    Coding,
    Extension,
    FhirBaseModel,
    Identifier,
    Reference,
)

PROFILE_URL = "https://fhir.medexa.ai/StructureDefinition/medexa-audit-event"
PROFILE_VERSION = "1.0.0"

AuditEventOutcome = Literal["0", "4", "8", "12"]


class AuditEventAgent(FhirBaseModel):
    who: Reference
    requestor: bool = True


class AuditEventSource(FhirBaseModel):
    observer: Reference


class AuditEventEntity(FhirBaseModel):
    what: Reference


class FhirAuditEvent(CanonicalResourceMixin):
    resourceType: Literal["AuditEvent"] = "AuditEvent"
    identifier: list[Identifier] = Field(default_factory=list)
    type: Coding
    action: Literal["C", "R", "U", "D", "E"] | None = None
    recorded: str
    # LLD's audit_event carries no outcome/success signal of its own — every
    # row is a record of something that *did* happen, so "0" (Success) is a
    # fixed Medexa default, not a value read off the row.
    outcome: AuditEventOutcome = "0"
    outcomeDesc: str | None = None  # noqa: N815 - FHIR wire field name
    agent: list[AuditEventAgent] = Field(default_factory=list)
    source: AuditEventSource
    entity: list[AuditEventEntity] = Field(default_factory=list)
    extension: list[Extension] = Field(default_factory=list)

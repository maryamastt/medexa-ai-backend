"""
WP-40 — `provenance` -> FHIR Provenance mapper.

Read-only (`to_fhir` only) — see types/provenance.py docstring.
"""
from __future__ import annotations

from apps.audit.models import Provenance
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.base import CodeableConcept, Extension, Identifier, Meta, Reference, dump
from apps.group_d.types.provenance import PROFILE_URL, PROFILE_VERSION, FhirProvenance


def to_fhir(provenance: Provenance) -> dict:
    """`provenance` row -> canonical FHIR Provenance dict."""
    agents = [{"type": CodeableConcept(text="source"), "who": Reference(display=provenance.source)}]
    if provenance.agent:
        agents.append({"type": CodeableConcept(text="agent"), "who": Reference(display=provenance.agent)})

    extensions: list[Extension] = [
        Extension(url=codesys.PROVENANCE_RULE_CITED_EXTENSION, valueString=rule_id)
        for rule_id in provenance.rule_ids
    ]
    if provenance.model_invocation_id:
        extensions.append(
            Extension(
                url=codesys.PROVENANCE_MODEL_INVOCATION_EXTENSION,
                valueIdentifier=Identifier(
                    system=idsys.MODEL_INVOCATION_ID, value=str(provenance.model_invocation_id)
                ),
            )
        )

    resource = FhirProvenance(
        id=str(provenance.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=[Identifier(system=idsys.PROVENANCE_ID, value=str(provenance.id), use="usual")],
        target=[
            Reference(
                reference=f"{provenance.resource_type}/{provenance.resource_id}",
                type=provenance.resource_type,
            )
        ],
        recorded=provenance.created_at.isoformat(),
        agent=agents,
        extension=extensions,
    )
    return dump(resource)

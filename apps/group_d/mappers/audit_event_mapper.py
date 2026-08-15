"""
WP-39 — `audit_event` -> FHIR AuditEvent mapper.

Read-only (`to_fhir` only): `AuditEvent.save()`/`.delete()` already refuse
mutation at the Django layer, and `sequence`/`prev_hash`/`hash` are computed
by the `trg_audit_event_chain` DB trigger — nothing about this resource is
ever constructed *from* a FHIR payload.

Caller note: `sequence`/`prev_hash`/`hash` are BEFORE INSERT trigger output,
which Django's INSERT does not return into the in-memory instance — call
`event.refresh_from_db()` after `AuditEvent.objects.create(...)` before
passing the row to `to_fhir()`, or those extensions will be silently omitted.
"""
from __future__ import annotations

from apps.audit.models import AuditEvent
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.audit_event import PROFILE_URL, PROFILE_VERSION, FhirAuditEvent
from apps.group_d.types.base import Coding, Extension, Identifier, Meta, Reference, dump


def to_fhir(event: AuditEvent) -> dict:
    """`audit_event` row -> canonical FHIR AuditEvent dict."""
    entities = []
    if event.case_id:
        entities.append(
            {"what": Reference(identifier=Identifier(system=idsys.CASE_REF, value=event.case.case_ref))}
        )

    extensions: list[Extension] = [
        Extension(url=codesys.AUDIT_EVENT_SEQUENCE_EXTENSION, valueDecimal=float(event.sequence)),
    ]
    if event.hash:
        extensions.append(Extension(url=codesys.AUDIT_EVENT_HASH_EXTENSION, valueString=bytes(event.hash).hex()))
    if event.prev_hash:
        extensions.append(
            Extension(url=codesys.AUDIT_EVENT_PREV_HASH_EXTENSION, valueString=bytes(event.prev_hash).hex())
        )
    if event.reason_category_id:
        extensions.append(
            Extension(url=codesys.AUDIT_EVENT_REASON_CATEGORY_EXTENSION, valueString=event.reason_category_id)
        )
    if event.reason_notes:
        extensions.append(Extension(url=codesys.AUDIT_EVENT_REASON_NOTES_EXTENSION, valueString=event.reason_notes))

    resource = FhirAuditEvent(
        id=str(event.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=[Identifier(system=idsys.AUDIT_EVENT_ID, value=str(event.id), use="usual")],
        type=Coding(system=codesys.AUDIT_ACTION_TYPE, code=event.action, display=event.action),
        recorded=event.occurred_at.isoformat(),
        outcomeDesc=event.detail,
        agent=[{"who": Reference(display=event.actor), "requestor": True}],
        source={"observer": Reference(identifier=Identifier(system=idsys.TENANT_ID, value=str(event.tenant_id)))},
        entity=entities,
        extension=extensions,
    )
    return dump(resource)

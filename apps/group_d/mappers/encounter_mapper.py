"""
WP-37 — `encounter` <-> FHIR Encounter mapper.

`facility_id` / `clinician_id` are free-text operational ids with no
canonical Organization/Practitioner resource in Group D yet, so they map to
logical (identifier-based) references rather than dereferenceable ones.
"""
from __future__ import annotations

import datetime as dt

from apps.claims.models import Case, Patient
from apps.encounters.models import Encounter
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.base import (
    CodeableConcept,
    Coding,
    Extension,
    Identifier,
    Meta,
    Period,
    Reference,
    dump,
)
from apps.group_d.types.encounter import (
    PROFILE_URL,
    PROFILE_VERSION,
    EncounterParticipant,
    FhirEncounter,
)


def _patient_reference(patient: Patient) -> Reference:
    return Reference(
        reference=f"Patient/{patient.fhir_patient_id or patient.id}",
        identifier=Identifier(system=idsys.PATIENT_ID, value=str(patient.id)),
    )


def to_fhir(encounter: Encounter) -> dict:
    """`encounter` row -> canonical FHIR Encounter dict."""
    participants: list[EncounterParticipant] = []
    if encounter.clinician_id:
        participants.append(
            EncounterParticipant(
                individual=Reference(
                    identifier=Identifier(system=idsys.CLINICIAN_ID, value=encounter.clinician_id)
                )
            )
        )

    service_provider = None
    if encounter.facility_id:
        service_provider = Reference(
            identifier=Identifier(system=idsys.FACILITY_ID, value=encounter.facility_id)
        )

    reason_codes: list[CodeableConcept] = []
    complaint = encounter.get_presenting_complaint()
    if complaint:
        reason_codes.append(CodeableConcept(text=complaint))

    extensions: list[Extension] = []
    if encounter.case_id:
        extensions.append(
            Extension(
                url=codesys.CASE_REF_EXTENSION,
                valueIdentifier=Identifier(system=idsys.CASE_REF, value=encounter.case.case_ref),
            )
        )

    # LLD tracks no explicit encounter-lifecycle status; this is a Medexa
    # convention (not HL7-mandated), not a documented DB->FHIR fact.
    status = "finished" if encounter.end_at else "in-progress"

    resource = FhirEncounter(
        id=encounter.fhir_encounter_id or str(encounter.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=[Identifier(system=idsys.ENCOUNTER_ID, value=str(encounter.id), use="usual")],
        status=status,
        subject=_patient_reference(encounter.patient),
        participant=participants,
        period=Period(
            start=encounter.start_at.isoformat() if encounter.start_at else None,
            end=encounter.end_at.isoformat() if encounter.end_at else None,
        ),
        reasonCode=reason_codes,
        serviceProvider=service_provider,
        extension=extensions,
        **{
            "class": Coding(
                system=codesys.ENCOUNTER_CLASS,
                code=codesys.ENCOUNTER_CLASS_DB_TO_FHIR.get(encounter.encounter_type),
                display=encounter.encounter_type,
            )
        },
    )
    return dump(resource)


def _extension_value(resource: dict, url: str) -> dict | None:
    for ext in resource.get("extension", []):
        if ext.get("url") == url:
            return ext
    return None


def apply_fhir_to_encounter(
    resource: dict, *, tenant, existing: Encounter | None = None
) -> Encounter:
    """
    Canonical FHIR Encounter dict -> unsaved/updated `encounter` row.

    Resolves `subject` (Patient, by pk from the literal reference) and,
    where present, the `case-ref` extension (Case, by natural key) directly
    from the DB — unlike Coverage's payer/tpa, both lookups here use fields
    Group D already treats as stable (Patient pk, Case.case_ref).
    """
    encounter = existing or Encounter(tenant=tenant)
    encounter.tenant = tenant

    subject_ref = (resource.get("subject") or {}).get("reference", "")
    patient_id = subject_ref.rsplit("/", 1)[-1]
    encounter.patient = Patient.objects.get(pk=patient_id, tenant=tenant)

    case_ext = _extension_value(resource, codesys.CASE_REF_EXTENSION)
    if case_ext:
        case_ref = (case_ext.get("valueIdentifier") or {}).get("value")
        if case_ref:
            encounter.case = Case.objects.filter(tenant=tenant, case_ref=case_ref).first()

    service_provider = resource.get("serviceProvider") or {}
    facility_identifier = service_provider.get("identifier") or {}
    if facility_identifier.get("value"):
        encounter.facility_id = facility_identifier["value"]

    for participant in resource.get("participant", []):
        individual_identifier = (participant.get("individual") or {}).get("identifier") or {}
        if individual_identifier.get("value"):
            encounter.clinician_id = individual_identifier["value"]
            break

    class_code = (resource.get("class") or {}).get("code")
    if class_code:
        encounter.encounter_type = codesys.ENCOUNTER_CLASS_FHIR_TO_DB.get(class_code)

    period = resource.get("period") or {}
    if period.get("start"):
        encounter.start_at = dt.datetime.fromisoformat(period["start"])
    if period.get("end"):
        encounter.end_at = dt.datetime.fromisoformat(period["end"])

    reason_codes = resource.get("reasonCode", [])
    if reason_codes and reason_codes[0].get("text"):
        encounter.set_presenting_complaint(reason_codes[0]["text"])

    resource_id = resource.get("id")
    if resource_id:
        encounter.fhir_encounter_id = resource_id

    return encounter

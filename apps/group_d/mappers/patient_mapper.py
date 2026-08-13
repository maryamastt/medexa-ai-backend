"""
WP-32 — `patient` <-> FHIR Patient mapper.

`to_fhir` decrypts PHI columns via the Patient model's own get_*/set_*
helpers (apps.claims.models.Patient) — the same trust boundary every other
app in this repo already relies on (see apps/reconciliation/tests.py). It
never writes ciphertext into the canonical resource.

`from_fhir` is the reverse mapping "where applicable" (the LLD does not
require a public API that lets external callers directly overwrite Patient
PHI columns; this mapper exists for round-tripping and for callers, such as
Group R intake, that construct/update a Patient row from an already-mapped
canonical resource).
"""
from __future__ import annotations

import datetime as dt

from apps.claims.models import Patient
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.constants.code_systems import GENDER_DB_TO_FHIR, GENDER_FHIR_TO_DB
from apps.group_d.types.base import (
    Address,
    ContactPoint,
    Extension,
    HumanName,
    Identifier,
    Meta,
    dump,
)
from apps.group_d.types.patient import PROFILE_URL, PROFILE_VERSION, FhirPatient

NATIONALITY_EXTENSION_URL = "http://hl7.org/fhir/StructureDefinition/patient-nationality"


def to_fhir(patient: Patient) -> dict:
    """`patient` row -> canonical FHIR Patient dict (JSON-mode, no ciphertext)."""
    identifiers: list[Identifier] = [
        Identifier(system=idsys.PATIENT_ID, value=str(patient.id), use="usual"),
    ]

    emirates_id = patient.get_emirates_id()
    if emirates_id:
        identifiers.append(
            Identifier(system=idsys.EMIRATES_ID, value=emirates_id, use="official")
        )
    if patient.mrn:
        identifiers.append(Identifier(system=idsys.MRN, value=patient.mrn, use="usual"))
    passport = patient.get_passport_number()
    if passport:
        identifiers.append(Identifier(system=idsys.PASSPORT, value=passport, use="secondary"))

    names: list[HumanName] = []
    full_name = patient.get_full_name()
    if full_name:
        names.append(HumanName(use="official", text=full_name))

    telecom: list[ContactPoint] = []
    phone = patient.get_contact_phone()
    if phone:
        telecom.append(ContactPoint(system="phone", value=phone, use="mobile"))
    if patient.contact_email:
        telecom.append(ContactPoint(system="email", value=str(patient.contact_email), use="home"))

    addresses: list[Address] = []
    if patient.city:
        addresses.append(Address(use="home", city=patient.city))

    extensions: list[Extension] = []
    if patient.nationality:
        extensions.append(
            Extension(
                url=NATIONALITY_EXTENSION_URL,
                valueString=patient.nationality,
            )
        )

    resource = FhirPatient(
        id=patient.fhir_patient_id or str(patient.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=identifiers,
        active=patient.deleted_at is None,
        name=names,
        telecom=telecom,
        gender=GENDER_DB_TO_FHIR.get(patient.gender) if patient.gender else None,
        birthDate=patient.date_of_birth.isoformat() if patient.date_of_birth else None,
        address=addresses,
        extension=extensions,
    )
    return dump(resource)


def _identifier_value(resource: dict, system: str) -> str | None:
    for ident in resource.get("identifier", []):
        if ident.get("system") == system:
            return ident.get("value")
    return None


def apply_fhir_to_patient(resource: dict, *, tenant, existing: Patient | None = None) -> Patient:
    """
    Canonical FHIR Patient dict -> unsaved/updated `patient` row.

    Caller is responsible for `.save()` (and for running the resource through
    apps.group_d.validation.validator.validate_resource first — this function
    does not validate).
    """
    patient = existing or Patient(tenant=tenant)
    patient.tenant = tenant

    emirates_id = _identifier_value(resource, idsys.EMIRATES_ID)
    if emirates_id:
        patient.set_emirates_id(emirates_id)

    mrn = _identifier_value(resource, idsys.MRN)
    if mrn:
        patient.mrn = mrn

    passport = _identifier_value(resource, idsys.PASSPORT)
    if passport:
        patient.set_passport_number(passport)

    names = resource.get("name", [])
    if names:
        full_name = names[0].get("text")
        if not full_name:
            given = " ".join(names[0].get("given", []))
            family = names[0].get("family", "")
            full_name = " ".join(p for p in [given, family] if p) or None
        if full_name:
            patient.set_full_name(full_name)

    for telecom in resource.get("telecom", []):
        if telecom.get("system") == "phone":
            patient.set_contact_phone(telecom.get("value"))
        elif telecom.get("system") == "email":
            patient.contact_email = telecom.get("value")

    gender = resource.get("gender")
    if gender:
        patient.gender = GENDER_FHIR_TO_DB.get(gender)

    birth_date = resource.get("birthDate")
    if birth_date:
        patient.date_of_birth = dt.date.fromisoformat(birth_date)

    addresses = resource.get("address", [])
    if addresses:
        patient.city = addresses[0].get("city")

    for extension in resource.get("extension", []):
        if extension.get("url") == NATIONALITY_EXTENSION_URL:
            patient.nationality = extension.get("valueString")

    resource_id = resource.get("id")
    if resource_id:
        patient.fhir_patient_id = resource_id

    return patient

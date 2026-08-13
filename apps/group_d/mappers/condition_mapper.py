"""
WP-37 — `diagnosis` <-> FHIR Condition mapper.

`diagnosis` has no direct patient FK; the subject is resolved via
`diagnosis.case.patient` (LLD §3.3.3/§3.3.4 — every diagnosis belongs to a
case, and every case belongs to a patient).
"""
from __future__ import annotations

from apps.claims.models import Case, Diagnosis, DictIcd10cm, Patient
from apps.encounters.models import Encounter
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.base import CodeableConcept, Coding, Extension, Identifier, Meta, Reference, dump
from apps.group_d.types.condition import PROFILE_URL, PROFILE_VERSION, FhirCondition


def _patient_reference(patient: Patient) -> Reference:
    return Reference(
        reference=f"Patient/{patient.fhir_patient_id or patient.id}",
        identifier=Identifier(system=idsys.PATIENT_ID, value=str(patient.id)),
    )


def _encounter_reference(encounter: Encounter) -> Reference:
    return Reference(
        reference=f"Encounter/{encounter.fhir_encounter_id or encounter.id}",
        identifier=Identifier(system=idsys.ENCOUNTER_ID, value=str(encounter.id)),
    )


def to_fhir(diagnosis: Diagnosis) -> dict:
    """`diagnosis` row -> canonical FHIR Condition dict."""
    patient = diagnosis.case.patient

    extensions: list[Extension] = [
        Extension(url=codesys.DIAGNOSIS_TYPE_EXTENSION, valueString=diagnosis.type),
        Extension(url=codesys.DIAGNOSIS_ORDINAL_EXTENSION, valueDecimal=float(diagnosis.ordinal)),
        Extension(url=codesys.DIAGNOSIS_IS_PRIMARY_EXTENSION, valueBoolean=diagnosis.is_primary),
        Extension(
            url=codesys.CASE_REF_EXTENSION,
            valueIdentifier=Identifier(system=idsys.CASE_REF, value=diagnosis.case.case_ref),
        ),
    ]

    resource = FhirCondition(
        id=str(diagnosis.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=[Identifier(system=idsys.CONDITION_ID, value=str(diagnosis.id), use="usual")],
        clinicalStatus=CodeableConcept(
            coding=[Coding(system=codesys.CONDITION_CLINICAL, code="active")]
        ),
        category=[
            CodeableConcept(
                coding=[Coding(system=codesys.CONDITION_CATEGORY, code="encounter-diagnosis")]
            )
        ],
        code=CodeableConcept(
            coding=[Coding(system=codesys.ICD10_CM, code=diagnosis.code_id, display=diagnosis.description)],
            text=diagnosis.description,
        ),
        subject=_patient_reference(patient),
        encounter=_encounter_reference(diagnosis.encounter) if diagnosis.encounter_id else None,
        extension=extensions,
    )
    return dump(resource)


def _extension_value(resource: dict, url: str) -> dict | None:
    for ext in resource.get("extension", []):
        if ext.get("url") == url:
            return ext
    return None


def apply_fhir_to_condition(
    resource: dict, *, tenant, case: Case, existing: Diagnosis | None = None
) -> Diagnosis:
    """
    Canonical FHIR Condition dict -> unsaved/updated `diagnosis` row.

    `case` must be supplied by the caller — `diagnosis.case` is not
    reconstructible from the resource alone without an additional DB lookup
    the mapper has no opinion on (the case-ref extension is descriptive here,
    not authoritative, mirroring Coverage's payer/tpa/package convention).
    """
    diagnosis = existing or Diagnosis(tenant=tenant, case=case)
    diagnosis.tenant = tenant
    diagnosis.case = case

    codings = (resource.get("code") or {}).get("coding", [])
    icd_coding = next((c for c in codings if c.get("system") == codesys.ICD10_CM), None)
    if icd_coding and icd_coding.get("code"):
        diagnosis.code = DictIcd10cm.objects.get(pk=icd_coding["code"])
    diagnosis.description = (resource.get("code") or {}).get("text", diagnosis.description)

    encounter_ref = (resource.get("encounter") or {}).get("reference")
    if encounter_ref:
        encounter_id = encounter_ref.rsplit("/", 1)[-1]
        diagnosis.encounter = Encounter.objects.filter(tenant=tenant, pk=encounter_id).first()

    type_ext = _extension_value(resource, codesys.DIAGNOSIS_TYPE_EXTENSION)
    if type_ext and type_ext.get("valueString"):
        diagnosis.type = type_ext["valueString"]

    ordinal_ext = _extension_value(resource, codesys.DIAGNOSIS_ORDINAL_EXTENSION)
    if ordinal_ext and ordinal_ext.get("valueDecimal") is not None:
        diagnosis.ordinal = int(ordinal_ext["valueDecimal"])

    is_primary_ext = _extension_value(resource, codesys.DIAGNOSIS_IS_PRIMARY_EXTENSION)
    if is_primary_ext and is_primary_ext.get("valueBoolean") is not None:
        diagnosis.is_primary = is_primary_ext["valueBoolean"]

    return diagnosis

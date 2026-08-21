"""
WP-37 — `service_line` <-> FHIR Procedure mapper.

`service_line` has no direct patient FK; the subject is resolved via
`service_line.case.patient`. `encounter` is resolved via `case.encounter`
(nullable) since ServiceLine itself carries no encounter FK.
"""
from __future__ import annotations

from apps.claims.models import Case, DictCpt, Patient, ServiceLine
from apps.common.enums import ActivityCodeSystem
from apps.encounters.models import Encounter
from apps.group_d.constants import code_systems as codesys
from apps.group_d.constants import identifier_systems as idsys
from apps.group_d.types.base import (
    CodeableConcept,
    Coding,
    Extension,
    Identifier,
    Meta,
    Money,
    Reference,
    dump,
)
from apps.group_d.types.procedure import PROFILE_URL, PROFILE_VERSION, FhirProcedure, ProcedurePerformer

CODE_SYSTEM_DB_TO_FHIR = {
    ActivityCodeSystem.CPT: codesys.CPT,
    ActivityCodeSystem.DHA_SERVICE: codesys.DHA_SERVICE,
}
CODE_SYSTEM_FHIR_TO_DB = {v: k for k, v in CODE_SYSTEM_DB_TO_FHIR.items()}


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


def to_fhir(service_line: ServiceLine) -> dict:
    """`service_line` row -> canonical FHIR Procedure dict."""
    case = service_line.case
    patient = case.patient

    identifiers: list[Identifier] = [
        Identifier(system=idsys.PROCEDURE_ID, value=str(service_line.id), use="usual"),
    ]
    if service_line.prior_authorization_id:
        identifiers.append(
            Identifier(system=idsys.PRIOR_AUTHORIZATION_ID, value=service_line.prior_authorization_id)
        )

    performers: list[ProcedurePerformer] = []
    if service_line.clinician_id:
        performers.append(
            ProcedurePerformer(
                actor=Reference(
                    identifier=Identifier(system=idsys.CLINICIAN_ID, value=service_line.clinician_id)
                )
            )
        )

    code_system = CODE_SYSTEM_DB_TO_FHIR.get(service_line.code_system, codesys.CPT)

    extensions: list[Extension] = [
        Extension(url=codesys.PROCEDURE_QUANTITY_EXTENSION, valueDecimal=float(service_line.quantity)),
        Extension(
            url=codesys.PROCEDURE_NET_AMOUNT_EXTENSION,
            valueMoney=Money(value=float(service_line.net_aed)),
        ),
        Extension(
            url=codesys.PROCEDURE_REQUESTED_AMOUNT_EXTENSION,
            valueMoney=Money(value=float(service_line.requested_amount_aed)),
        ),
        Extension(url=codesys.PROCEDURE_AUTH_REQUIRED_EXTENSION, valueBoolean=service_line.auth_required),
        Extension(url=codesys.PROCEDURE_AUTH_DECISION_EXTENSION, valueString=service_line.auth_decision),
        Extension(url=codesys.PROCEDURE_DOC_READY_EXTENSION, valueBoolean=service_line.doc_ready),
    ]
    if service_line.modifier:
        extensions.append(Extension(url=codesys.PROCEDURE_MODIFIER_EXTENSION, valueString=service_line.modifier))
    if service_line.approved_amount_aed is not None:
        extensions.append(
            Extension(
                url=codesys.PROCEDURE_APPROVED_AMOUNT_EXTENSION,
                valueMoney=Money(value=float(service_line.approved_amount_aed)),
            )
        )

    resource = FhirProcedure(
        id=str(service_line.id),
        meta=Meta(versionId=PROFILE_VERSION, profile=[PROFILE_URL]),
        identifier=identifiers,
        code=CodeableConcept(
            coding=[Coding(system=code_system, code=service_line.code_id, display=service_line.description)],
            text=service_line.description,
        ),
        subject=_patient_reference(patient),
        encounter=_encounter_reference(case.encounter) if case.encounter_id else None,
        performer=performers,
        extension=extensions,
    )
    return dump(resource)


def _extension_value(resource: dict, url: str) -> dict | None:
    for ext in resource.get("extension", []):
        if ext.get("url") == url:
            return ext
    return None


def apply_fhir_to_procedure(
    resource: dict, *, tenant, case: Case, existing: ServiceLine | None = None
) -> ServiceLine:
    """
    Canonical FHIR Procedure dict -> unsaved/updated `service_line` row.

    `case` must be supplied by the caller, same convention as
    condition_mapper.apply_fhir_to_condition.
    """
    service_line = existing or ServiceLine(tenant=tenant, case=case)
    service_line.tenant = tenant
    service_line.case = case

    codings = (resource.get("code") or {}).get("coding", [])
    if codings:
        coding = codings[0]
        if coding.get("code"):
            service_line.code = DictCpt.objects.get(pk=coding["code"])
        service_line.code_system = CODE_SYSTEM_FHIR_TO_DB.get(coding.get("system"), ActivityCodeSystem.CPT)
    service_line.description = (resource.get("code") or {}).get("text", service_line.description)

    for ident in resource.get("identifier", []):
        if ident.get("system") == idsys.PRIOR_AUTHORIZATION_ID:
            service_line.prior_authorization_id = ident.get("value")

    for performer in resource.get("performer", []):
        clinician_identifier = (performer.get("actor") or {}).get("identifier") or {}
        if clinician_identifier.get("value"):
            service_line.clinician_id = clinician_identifier["value"]
            break

    quantity_ext = _extension_value(resource, codesys.PROCEDURE_QUANTITY_EXTENSION)
    if quantity_ext and quantity_ext.get("valueDecimal") is not None:
        service_line.quantity = quantity_ext["valueDecimal"]

    modifier_ext = _extension_value(resource, codesys.PROCEDURE_MODIFIER_EXTENSION)
    if modifier_ext and modifier_ext.get("valueString"):
        service_line.modifier = modifier_ext["valueString"]

    money_extension_fields = {
        codesys.PROCEDURE_NET_AMOUNT_EXTENSION: "net_aed",
        codesys.PROCEDURE_REQUESTED_AMOUNT_EXTENSION: "requested_amount_aed",
        codesys.PROCEDURE_APPROVED_AMOUNT_EXTENSION: "approved_amount_aed",
    }
    for url, field_name in money_extension_fields.items():
        ext = _extension_value(resource, url)
        if ext and ext.get("valueMoney", {}).get("value") is not None:
            setattr(service_line, field_name, ext["valueMoney"]["value"])

    auth_required_ext = _extension_value(resource, codesys.PROCEDURE_AUTH_REQUIRED_EXTENSION)
    if auth_required_ext and auth_required_ext.get("valueBoolean") is not None:
        service_line.auth_required = auth_required_ext["valueBoolean"]

    auth_decision_ext = _extension_value(resource, codesys.PROCEDURE_AUTH_DECISION_EXTENSION)
    if auth_decision_ext and auth_decision_ext.get("valueString"):
        service_line.auth_decision = auth_decision_ext["valueString"]

    doc_ready_ext = _extension_value(resource, codesys.PROCEDURE_DOC_READY_EXTENSION)
    if doc_ready_ext and doc_ready_ext.get("valueBoolean") is not None:
        service_line.doc_ready = doc_ready_ext["valueBoolean"]

    return service_line

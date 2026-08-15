"""WP-37 — build FHIR Encounter with Condition + Procedure (in memory)."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION

# API Spec class → FHIR class code + DB EncounterType later
_CLASS_TO_FHIR = {
    "OUTPATIENT": "AMB",
    "INPATIENT": "IMP",
    "EMERGENCY": "EMER",
    "DAY_CASE": "SS",
}


def build_condition_fhir(
    *,
    code: str,
    system: str = "ICD-10-CM",
    diagnosis_type: str = "Principal",
    display: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """One diagnosis as FHIR Condition (contained inside Encounter)."""
    dtype = diagnosis_type.strip().capitalize()
    if dtype.upper() == "PRINCIPAL":
        dtype = "Principal"
    elif dtype.upper() == "SECONDARY":
        dtype = "Secondary"
    elif dtype.upper() == "ADMITTING":
        # DB enum has Principal/Secondary only — map Admitting → Secondary + flag
        dtype = "Secondary"
    return {
        "resourceType": "Condition",
        "id": fhir_id or str(uuid4()),
        "code": {
            "coding": [{"system": system, "code": code, "display": display or code}],
        },
        # Medexa rank: Principal vs Secondary (WP-37 / BRVR principal rules)
        "category": [
            {
                "coding": [
                    {
                        "system": "https://medexa.ae/fhir/diagnosis-type",
                        "code": dtype,
                    }
                ]
            }
        ],
    }


def build_procedure_fhir(
    *,
    code: str,
    system: str = "CPT",
    quantity: float | str = 1,
    net_amount: str = "0.00",
    clinician_licence: str,
    display: str | None = None,
    prior_authorization_id: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """One billable activity as FHIR Procedure (contained)."""
    resource: dict[str, Any] = {
        "resourceType": "Procedure",
        "id": fhir_id or str(uuid4()),
        "status": "completed",
        "code": {
            "coding": [{"system": system, "code": code, "display": display or code}],
        },
        "performer": [
            {"actor": {"identifier": {"value": clinician_licence}}}
        ],
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/quantity",
                "valueDecimal": float(quantity),
            },
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/net-aed",
                "valueString": str(net_amount),
            },
        ],
    }
    if prior_authorization_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/prior-authorization-id",
                "valueString": prior_authorization_id,
            }
        )
    return resource


def build_encounter_fhir(
    *,
    patient_fhir_id: str,
    facility_id: str,
    clinician_licence: str,
    start_at: str,
    encounter_class: str = "OUTPATIENT",
    end_at: str | None = None,
    coverage_fhir_id: str | None = None,
    case_id: str | None = None,
    presenting_complaint: str | None = None,
    diagnoses: list[dict[str, Any]] | None = None,
    service_lines: list[dict[str, Any]] | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    Full visit as FHIR Encounter.
    diagnoses / service_lines items are already Condition/Procedure dicts,
    or compact API-like dicts that we normalize below.
    """
    eid = fhir_id or str(uuid4())
    fhir_class = _CLASS_TO_FHIR.get(encounter_class.upper(), "AMB")

    contained: list[dict[str, Any]] = []
    diagnosis_refs: list[dict[str, Any]] = []
    for raw in diagnoses or []:
        if raw.get("resourceType") == "Condition":
            cond = raw
        else:
            code_obj = raw.get("code") or {}
            cond = build_condition_fhir(
                code=str(code_obj.get("code") or raw.get("code") or ""),
                system=str(code_obj.get("system") or "ICD-10-CM"),
                diagnosis_type=str(raw.get("type") or "Principal"),
                display=code_obj.get("display"),
            )
        contained.append(cond)
        diagnosis_refs.append({"condition": {"reference": f"#{cond['id']}"}})

    for raw in service_lines or []:
        if raw.get("resourceType") == "Procedure":
            contained.append(raw)
            continue
        code_obj = raw.get("code") or {}
        net = raw.get("net") or {}
        contained.append(
            build_procedure_fhir(
                code=str(code_obj.get("code") or ""),
                system=str(code_obj.get("system") or "CPT"),
                quantity=raw.get("quantity") or 1,
                net_amount=str(net.get("amount") or raw.get("netAmount") or "0.00"),
                clinician_licence=str(
                    raw.get("clinicianLicenceId") or clinician_licence
                ),
                display=code_obj.get("display"),
                prior_authorization_id=raw.get("priorAuthorizationId"),
            )
        )

    resource: dict[str, Any] = {
        "resourceType": "Encounter",
        "id": eid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/Encounter|{PROFILE_VERSION}"
            ]
        },
        "status": "in-progress",
        "class": {
            "system": "http://terminology.hl7.org/CodeSystem/v3-ActCode",
            "code": fhir_class,
        },
        "subject": {"reference": f"Patient/{patient_fhir_id}"},
        "period": {"start": start_at},
        "serviceProvider": {"identifier": {"value": facility_id}},
        "participant": [
            {
                "individual": {
                    "identifier": {"value": clinician_licence},
                }
            }
        ],
        "contained": contained,
        "diagnosis": diagnosis_refs,
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/encounter-class-api",
                "valueString": encounter_class.upper(),
            }
        ],
    }
    if end_at:
        resource["period"]["end"] = end_at
    if coverage_fhir_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/coverage-id",
                "valueString": f"Coverage/{coverage_fhir_id}",
            }
        )
    if case_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/case-id",
                "valueString": str(case_id),
            }
        )
    if presenting_complaint:
        resource["reasonCode"] = [{"text": presenting_complaint}]
    return resource
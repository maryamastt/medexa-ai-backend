"""Encounter / Condition / Procedure ↔ rows ↔ API Spec."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Mapping
from uuid import UUID

from django.db import transaction
from django.utils.dateparse import parse_datetime

from apps.canonical.ports import FhirResource
from apps.claims.models import Case, Diagnosis, DictCpt, DictIcd10cm, Patient, ServiceLine
from apps.common.enums import ActivityCodeSystem, DiagnosisType, EncounterType
from apps.encounters.models import Encounter

_FHIR_CLASS_TO_DB = {
    "AMB": EncounterType.OUTPATIENT,
    "IMP": EncounterType.INPATIENT,
    "EMER": EncounterType.EMERGENCY,
    "SS": EncounterType.DAY_CASE,
}

_API_CLASS_TO_DB = {
    "OUTPATIENT": EncounterType.OUTPATIENT,
    "INPATIENT": EncounterType.INPATIENT,
    "EMERGENCY": EncounterType.EMERGENCY,
    "DAY_CASE": EncounterType.DAY_CASE,
}


def _parse_dt(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value
    return parse_datetime(str(value).replace("Z", "+00:00"))


def _ext(resource: Mapping[str, Any], suffix: str) -> Any:
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return (
                ext.get("valueString")
                or ext.get("valueDecimal")
                or ext.get("valueBoolean")
            )
    return None


def _patient_uuid(tenant_id: UUID, patient_ref: str) -> Patient | None:
    fhir = patient_ref.replace("Patient/", "")
    row = Patient.objects.filter(
        tenant_id=tenant_id, fhir_patient_id=f"Patient/{fhir}"
    ).first()
    if row is None:
        row = Patient.objects.filter(tenant_id=tenant_id, id=fhir).first()
    return row


def put_encounter_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    fhir_id = str(resource.get("id") or "")
    subject = (resource.get("subject") or {}).get("reference") or ""
    patient = _patient_uuid(tenant_id, subject)
    if patient is None:
        raise ValueError("Encounter.subject Patient not found")

    api_class = _ext(resource, "encounter-class-api") or "OUTPATIENT"
    enc_type = _API_CLASS_TO_DB.get(str(api_class).upper())
    if enc_type is None:
        fhir_code = (resource.get("class") or {}).get("code")
        enc_type = _FHIR_CLASS_TO_DB.get(str(fhir_code), EncounterType.OUTPATIENT)

    facility = (
        (resource.get("serviceProvider") or {}).get("identifier") or {}
    ).get("value") or ""
    clinician = ""
    for part in resource.get("participant") or []:
        if isinstance(part, dict):
            clinician = (
                (part.get("individual") or {}).get("identifier") or {}
            ).get("value") or clinician

    period = resource.get("period") or {}
    start = _parse_dt(period.get("start"))
    end = _parse_dt(period.get("end"))
    if start is None:
        raise ValueError("Encounter.period.start is required")

    reason = resource.get("reasonCode") or []
    complaint = None
    if reason and isinstance(reason[0], dict):
        complaint = reason[0].get("text")

    case_raw = _ext(resource, "case-id")
    case = None
    if case_raw:
        case = Case.objects.filter(tenant_id=tenant_id, id=case_raw).first()
        if case is None:
            case = Case.objects.filter(tenant_id=tenant_id, case_ref=case_raw).first()

    contained = resource.get("contained") or []
    conditions = [
        c
        for c in contained
        if isinstance(c, dict) and c.get("resourceType") == "Condition"
    ]
    procedures = [
        c
        for c in contained
        if isinstance(c, dict) and c.get("resourceType") == "Procedure"
    ]

    if (conditions or procedures) and case is None:
        raise ValueError(
            "Diagnoses/service lines require caseId in this schema "
            "(Diagnosis.case and ServiceLine.case are NOT NULL). "
            "Create the encounter header first, or pass caseId."
        )

    with transaction.atomic():
        row = Encounter.objects.filter(
            tenant_id=tenant_id, fhir_encounter_id=f"Encounter/{fhir_id}"
        ).first()
        if row is None:
            row = Encounter(tenant_id=tenant_id, patient=patient)
        row.patient = patient
        row.case = case
        row.facility_id = facility
        row.clinician_id = clinician
        row.encounter_type = enc_type
        row.start_at = start
        row.end_at = end
        row.fhir_encounter_id = f"Encounter/{fhir_id}"
        if complaint:
            row.set_presenting_complaint(complaint)
        row.save()

        if case is not None:
            Diagnosis.objects.filter(
                tenant_id=tenant_id, encounter=row, case=case
            ).delete()
            ordinal = 1
            for cond in conditions:
                coding = ((cond.get("code") or {}).get("coding") or [{}])[0]
                code = str(coding.get("code") or "")
                icd = DictIcd10cm.objects.filter(pk=code).first()
                if icd is None:
                    raise ValueError(f"Unknown ICD-10-CM code: {code}")
                dtype = DiagnosisType.SECONDARY
                for cat in cond.get("category") or []:
                    for c in (cat.get("coding") or []) if isinstance(cat, dict) else []:
                        if str(c.get("code", "")).lower() == "principal":
                            dtype = DiagnosisType.PRINCIPAL
                Diagnosis.objects.create(
                    tenant_id=tenant_id,
                    case=case,
                    encounter=row,
                    code=icd,
                    description=str(coding.get("display") or icd.description),
                    type=dtype,
                    is_primary=(dtype == DiagnosisType.PRINCIPAL),
                    ordinal=ordinal,
                )
                ordinal += 1

            if procedures and not ServiceLine.objects.filter(case=case).exists():
                for proc in procedures:
                    coding = ((proc.get("code") or {}).get("coding") or [{}])[0]
                    code = str(coding.get("code") or "")
                    system = str(coding.get("system") or "CPT").upper()
                    cpt = DictCpt.objects.filter(pk=code).first()
                    if cpt is None:
                        raise ValueError(
                            f"Activity code {code} not in dict_cpt. Seed dictionary first."
                        )
                    qty = Decimal(str(_ext(proc, "quantity") or 1))
                    net = Decimal(str(_ext(proc, "net-aed") or "0.00"))
                    perf = (proc.get("performer") or [{}])[0]
                    clin = (
                        (
                            (perf.get("actor") or {}).get("identifier") or {}
                        ).get("value")
                        if isinstance(perf, dict)
                        else clinician
                    ) or clinician
                    code_system = (
                        ActivityCodeSystem.DHA_SERVICE
                        if "DHA" in system
                        else ActivityCodeSystem.CPT
                    )
                    ServiceLine.objects.create(
                        tenant_id=tenant_id,
                        case=case,
                        code=cpt,
                        code_system=code_system,
                        description=str(coding.get("display") or cpt.description),
                        quantity=qty,
                        net_aed=net,
                        clinician_id=str(clin),
                        requested_amount_aed=net,
                        prior_authorization_id=_ext(
                            proc, "prior-authorization-id"
                        ),
                    )

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(row.id)
    out["_display_id"] = f"ENC-{str(row.id).replace('-', '')[:8].upper()}"
    return out


def encounter_to_api(row: Encounter, *, tenant_id: str) -> dict[str, Any]:
    """API Spec §5.3 Encounter projection."""
    class_map = {
        EncounterType.OUTPATIENT: "OUTPATIENT",
        EncounterType.INPATIENT: "INPATIENT",
        EncounterType.EMERGENCY: "EMERGENCY",
        EncounterType.DAY_CASE: "DAY_CASE",
    }
    diagnoses: list[dict[str, Any]] = []
    service_lines: list[dict[str, Any]] = []
    if row.case_id:
        for d in Diagnosis.objects.filter(encounter=row).select_related("code"):
            diagnoses.append(
                {
                    "id": str(d.id),
                    "type": d.type.upper(),
                    "code": {
                        "system": "ICD-10-CM",
                        "code": d.code_id,
                        "display": d.description,
                    },
                }
            )
        for s in ServiceLine.objects.filter(case_id=row.case_id).select_related(
            "code"
        ):
            service_lines.append(
                {
                    "id": str(s.id),
                    "code": {
                        "system": s.code_system,
                        "code": s.code_id,
                        "display": s.description,
                    },
                    "quantity": float(s.quantity),
                    "net": {"amount": f"{s.net_aed:.2f}", "currency": "AED"},
                    "clinicianLicenceId": s.clinician_id,
                    "priorAuthorizationId": s.prior_authorization_id,
                }
            )

    return {
        "id": f"ENC-{str(row.id).replace('-', '')[:8].upper()}",
        "patientId": f"PAT-{str(row.patient_id).replace('-', '')[:8].upper()}",
        "class": class_map.get(row.encounter_type, "OUTPATIENT"),
        "facilityId": row.facility_id,
        "clinician": {"dhaLicenceId": row.clinician_id},
        "period": {
            "start": (
                row.start_at.isoformat().replace("+00:00", "Z")
                if row.start_at
                else None
            ),
            "end": (
                row.end_at.isoformat().replace("+00:00", "Z") if row.end_at else None
            ),
        },
        "status": "OPEN" if row.case_id is None else "CODED",
        "diagnoses": diagnoses,
        "serviceLines": service_lines,
        "caseId": str(row.case_id) if row.case_id else None,
        "fhirId": row.fhir_encounter_id,
        "rowId": str(row.id),
    }

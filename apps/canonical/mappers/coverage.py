"""Coverage: FHIR ↔ row ↔ API Spec projection."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from django.db import transaction

from apps.canonical.identifiers import DefaultIdentifierService
from apps.canonical.ports import FhirResource
from apps.claims.models import Coverage, Patient, Payer
from apps.common.encryption import hash_value
from apps.common.enums import CoverageStatus


def _parse_date(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        return value.date()
    text = str(value).strip()[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def put_coverage_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    fhir_id = str(resource.get("id") or "")
    member_id = str(resource.get("subscriberId") or "")
    payor = (resource.get("payor") or [{}])[0]
    payer_code = ""
    if isinstance(payor, dict):
        ident = payor.get("identifier") or {}
        payer_code = str(ident.get("value") or "")

    beneficiary = resource.get("beneficiary") or {}
    patient_ref = str(beneficiary.get("reference") or "")
    patient_fhir = patient_ref.replace("Patient/", "")

    patient = Patient.objects.filter(
        tenant_id=tenant_id, fhir_patient_id=f"Patient/{patient_fhir}"
    ).first()
    if patient is None:
        patient = Patient.objects.filter(tenant_id=tenant_id, id=patient_fhir).first()
    if patient is None:
        raise ValueError("Coverage.beneficiary Patient not found for tenant")

    payer = Payer.objects.filter(payer_code=payer_code, active=True).first()
    unrecognized = any(
        isinstance(ext, dict)
        and str(ext.get("url", "")).endswith("payer-unrecognized")
        and ext.get("valueBoolean") is True
        for ext in (resource.get("extension") or [])
    )
    if payer is None:
        # BIG 4: do not invent INS999.
        raise ValueError(
            f"Unrecognized payer_code={payer_code!r}. "
            "Flag for human review; do not silent-default."
        )

    status_map = {
        "active": CoverageStatus.ACTIVE,
        "cancelled": CoverageStatus.INACTIVE,
        "draft": CoverageStatus.UNKNOWN,
    }
    status = status_map.get(
        str(resource.get("status") or "active").lower(), CoverageStatus.UNKNOWN
    )

    plan_name = None
    for cls in resource.get("class") or []:
        if isinstance(cls, dict):
            plan_name = cls.get("value")

    period = resource.get("period") or {}
    member_hash = hash_value(member_id)
    start = _parse_date(period.get("start"))
    end = _parse_date(period.get("end"))

    with transaction.atomic():
        row = Coverage.objects.filter(
            tenant_id=tenant_id, payer=payer, member_id_hash=member_hash
        ).first()
        if row is None:
            row = Coverage(tenant_id=tenant_id, patient=patient, payer=payer)
        else:
            row.patient = patient
            row.payer = payer
        row.set_member_id(member_id)
        row.plan_name = plan_name
        row.status = status
        if start is not None:
            row.effective_from = start
        if end is not None:
            row.effective_to = end
        row.fhir_coverage_id = f"Coverage/{fhir_id}"
        if unrecognized and row.status == CoverageStatus.ACTIVE:
            row.status = CoverageStatus.UNKNOWN
        row.save()

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(row.id)
    out["_display_id"] = f"COV-{str(row.id).replace('-', '')[:8].upper()}"
    return out


def coverage_to_api(
    row: Coverage, *, tenant_id: str, include_value: bool = False
) -> dict[str, Any]:
    ids = DefaultIdentifierService()
    member = row.get_member_id() or ""
    tokenized = ids.tokenize(
        tenant_id=tenant_id, id_type="MEMBER_ID", value=member
    )
    identifier: dict[str, Any] = {
        "type": tokenized["type"],
        "token": tokenized["token"],
        "masked": tokenized["masked"],
    }
    if include_value:
        identifier["value"] = member
    return {
        "id": f"COV-{str(row.id).replace('-', '')[:8].upper()}",
        "patientId": f"PAT-{str(row.patient_id).replace('-', '')[:8].upper()}",
        "payer": {"code": row.payer.payer_code, "name": row.payer.name},
        "member": identifier,
        "status": (row.status or "Unknown").upper().replace("-", "_").replace(" ", "_"),
        "planName": row.plan_name,
        "period": {
            "start": row.effective_from.isoformat() if row.effective_from else None,
            "end": row.effective_to.isoformat() if row.effective_to else None,
        },
        "fhirId": row.fhir_coverage_id,
        "rowId": str(row.id),
    }

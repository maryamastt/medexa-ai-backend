"""Patient: FHIR ↔ row ↔ API Spec projection."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from django.db import transaction

from apps.canonical.constants import EMIRATES_ID_SYSTEM, EMIRATES_ID_TYPE
from apps.canonical.identifiers import DefaultIdentifierService, normalize_emirates_id
from apps.canonical.ports import FhirResource
from apps.claims.models import Patient
from apps.common.encryption import hash_value
from apps.common.enums import Gender, PatientSource

_GENDER_TO_DB = {
    "male": Gender.MALE,
    "female": Gender.FEMALE,
    "other": Gender.OTHER,
    "unknown": Gender.UNKNOWN,
    "m": Gender.MALE,
    "f": Gender.FEMALE,
}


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


def _eid_from_fhir(resource: FhirResource) -> str:
    for ident in resource.get("identifier") or []:
        if isinstance(ident, dict) and ident.get("system") == EMIRATES_ID_SYSTEM:
            return normalize_emirates_id(str(ident.get("value") or ""))
    raise ValueError("Patient FHIR resource missing Emirates ID identifier")


def _name_from_fhir(resource: FhirResource) -> str:
    names = resource.get("name") or []
    if names and isinstance(names[0], dict):
        return str(names[0].get("text") or "").strip()
    return ""


def put_patient_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Persist Patient columns (LLD §3.3.2). Sets fhir_patient_id.
    Called only after WP-41 via CanonicalWriteService / RelationalFhirStore.
    """
    eid = _eid_from_fhir(resource)
    full_name = _name_from_fhir(resource) or "Unknown"
    fhir_id = str(resource.get("id") or "")
    gender_raw = str(resource.get("gender") or "unknown").lower()
    gender = _GENDER_TO_DB.get(gender_raw, Gender.UNKNOWN)

    mrn = None
    for ident in resource.get("identifier") or []:
        if isinstance(ident, dict) and ident.get("system") == "urn:medexa:mrn":
            mrn = ident.get("value")

    city = None
    addresses = resource.get("address") or []
    if addresses and isinstance(addresses[0], dict):
        city = addresses[0].get("city")

    nationality = None
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith("nationality"):
            nationality = ext.get("valueString")

    birth = _parse_date(resource.get("birthDate"))
    eid_hash = hash_value(eid)

    with transaction.atomic():
        row = Patient.objects.filter(
            tenant_id=tenant_id, emirates_id_hash=eid_hash
        ).first()
        if row is None:
            row = Patient(tenant_id=tenant_id, source=PatientSource.MANUAL)
        row.set_emirates_id(eid)
        row.set_full_name(full_name)
        row.mrn = mrn
        row.gender = gender
        if birth is not None:
            row.date_of_birth = birth
        row.city = city
        row.nationality = nationality
        row.fhir_patient_id = f"Patient/{fhir_id}"
        row.save()

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(row.id)
    out["_display_id"] = f"PAT-{str(row.id).replace('-', '')[:8].upper()}"
    return out


def patient_to_api(
    row: Patient,
    *,
    tenant_id: str,
    include_value: bool = False,
) -> dict[str, Any]:
    """API Spec §5.2 Patient projection — tokens by default."""
    ids = DefaultIdentifierService()
    eid = row.get_emirates_id() or ""
    tokenized = ids.tokenize(
        tenant_id=tenant_id, id_type=EMIRATES_ID_TYPE, value=eid
    )
    identifier: dict[str, Any] = {
        "type": tokenized["type"],
        "token": tokenized["token"],
        "masked": tokenized["masked"],
    }
    if include_value:
        identifier["value"] = eid

    gender_map = {
        Gender.MALE: "MALE",
        Gender.FEMALE: "FEMALE",
        Gender.OTHER: "OTHER",
        Gender.UNKNOWN: "UNKNOWN",
    }
    return {
        "id": f"PAT-{str(row.id).replace('-', '')[:8].upper()}",
        "identifiers": [identifier],
        "name": {"text": row.get_full_name() or ""},
        "birthDate": row.date_of_birth.isoformat() if row.date_of_birth else None,
        "gender": gender_map.get(row.gender, "UNKNOWN"),
        "nationality": {"code": row.nationality} if row.nationality else None,
        "city": row.city,
        "audit": {
            "createdAt": (
                row.created_at.isoformat().replace("+00:00", "Z")
                if row.created_at
                else None
            ),
            "updatedAt": (
                row.updated_at.isoformat().replace("+00:00", "Z")
                if row.updated_at
                else None
            ),
            "version": str(int(row.updated_at.timestamp())) if row.updated_at else "1",
        },
        "fhirId": row.fhir_patient_id,
        "rowId": str(row.id),
    }

"""WP-32 Patient profile — build / check FHIR Patient in memory."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import EMIRATES_ID_SYSTEM, PROFILE_VERSION
from apps.canonical.identifiers import normalize_emirates_id


def build_patient_fhir(
    *,
    emirates_id: str,
    full_name: str,
    gender: str | None = None,
    birth_date: str | None = None,
    mrn: str | None = None,
    city: str | None = None,
    nationality: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """Turn intake fields into a FHIR R4 Patient dict (still in memory)."""
    eid = normalize_emirates_id(emirates_id)
    resource: dict[str, Any] = {
        "resourceType": "Patient",
        "id": fhir_id or str(uuid4()),
        "meta": {"profile": [f"https://medexa.ae/fhir/StructureDefinition/Patient|{PROFILE_VERSION}"]},
        "identifier": [
            {
                "system": EMIRATES_ID_SYSTEM,
                "value": eid,
            }
        ],
        "name": [{"text": full_name}],
    }
    if mrn:
        resource["identifier"].append({"system": "urn:medexa:mrn", "value": mrn})
    if gender:
        # API Spec: MALE/FEMALE. FHIR R4: male/female.
        g = gender.strip().lower()
        resource["gender"] = g if g in {"male", "female", "other", "unknown"} else "unknown"
    if birth_date:
        resource["birthDate"] = birth_date
    if city:
        resource["address"] = [{"city": city}]
    if nationality:
        resource["extension"] = [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/nationality",
                "valueString": nationality,
            }
        ]
    return resource
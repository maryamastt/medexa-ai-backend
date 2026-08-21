"""WP-33 Coverage profile — build FHIR Coverage in memory."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION


def build_coverage_fhir(
    *,
    patient_fhir_id: str,
    payer_code: str,
    payer_display: str,
    member_id: str,
    status: str = "active",
    plan_name: str | None = None,
    effective_from: str | None = None,
    effective_to: str | None = None,
    fhir_id: str | None = None,
    payer_recognized: bool = True,
) -> dict[str, Any]:
    resource: dict[str, Any] = {
        "resourceType": "Coverage",
        "id": fhir_id or str(uuid4()),
        "meta": {"profile": [f"https://medexa.ae/fhir/StructureDefinition/Coverage|{PROFILE_VERSION}"]},
        "status": status.lower() if status else "active",
        "beneficiary": {"reference": f"Patient/{patient_fhir_id}"},
        "subscriberId": member_id,
        "payor": [{"identifier": {"value": payer_code}, "display": payer_display}],
    }
    if plan_name:
        resource["class"] = [
            {"type": {"coding": [{"code": "plan"}]}, "value": plan_name}
        ]
    if effective_from or effective_to:
        period: dict[str, str] = {}
        if effective_from:
            period["start"] = effective_from
        if effective_to:
            period["end"] = effective_to
        resource["period"] = period
    # BIG 4: unrecognized payer is flagged, not silently defaulted to INS999.
    if not payer_recognized:
        resource["extension"] = [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/payer-unrecognized",
                "valueBoolean": True,
            }
        ]
    return resource
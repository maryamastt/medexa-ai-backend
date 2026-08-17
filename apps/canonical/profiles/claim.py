"""WP-35 — FHIR Claim for preauthorization OR claim (one model, two uses)."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION


def build_claim_fhir(
    *,
    use: str,
    patient_fhir_id: str,
    encounter_fhir_id: str | None = None,
    facility_id: str,
    diagnoses: list[dict[str, Any]],
    items: list[dict[str, Any]],
    insurer_payer_code: str | None = None,
    gross: str = "0.00",
    patient_share: str = "0.00",
    net: str = "0.00",
    case_id: str | None = None,
    authorization_request_id: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    diagnoses: [{type: Principal|Secondary, code, system?, display?}, ...]
    items: [{code, system?, quantity, net_amount, clinician_licence, sequence?}, ...]
    use: 'preauthorization' | 'claim'
    """
    use_norm = use.strip().lower()
    if use_norm not in {"preauthorization", "claim"}:
        raise ValueError("Claim.use must be preauthorization or claim")

    cid = fhir_id or str(uuid4())
    diagnosis_fhir: list[dict[str, Any]] = []
    for i, d in enumerate(diagnoses, start=1):
        code = d.get("code")
        if isinstance(code, dict):
            system = code.get("system") or "ICD-10-CM"
            value = code.get("code")
            display = code.get("display")
        else:
            system = d.get("system") or "ICD-10-CM"
            value = code
            display = d.get("display")
        dtype = str(d.get("type") or "Principal")
        diagnosis_fhir.append(
            {
                "sequence": i,
                "diagnosisCodeableConcept": {
                    "coding": [
                        {
                            "system": system,
                            "code": str(value),
                            "display": display or str(value),
                        }
                    ]
                },
                # Medexa convenience field for WP-41 principal check
                "type": dtype if dtype.lower() != "principal" else "Principal",
            }
        )

    item_fhir: list[dict[str, Any]] = []
    for i, it in enumerate(items, start=1):
        code = it.get("code")
        if isinstance(code, dict):
            system = code.get("system") or "CPT"
            value = code.get("code")
            display = code.get("display")
        else:
            system = it.get("system") or "CPT"
            value = code
            display = it.get("display")
        net_amt = it.get("net_amount") or it.get("net") or "0.00"
        if isinstance(net_amt, dict):
            net_amt = net_amt.get("amount") or "0.00"
        item_fhir.append(
            {
                "sequence": int(it.get("sequence") or i),
                "productOrService": {
                    "coding": [
                        {
                            "system": system,
                            "code": str(value),
                            "display": display or str(value),
                        }
                    ]
                },
                "quantity": {"value": float(it.get("quantity") or 1)},
                "unitPrice": {
                    "value": float(net_amt),
                    "currency": "AED",
                },
                "net": {"value": float(net_amt), "currency": "AED"},
                "extension": [
                    {
                        "url": "https://medexa.ae/fhir/StructureDefinition/clinician-licence",
                        "valueString": str(it.get("clinician_licence") or it.get("clinicianLicenceId") or ""),
                    }
                ],
            }
        )

    resource: dict[str, Any] = {
        "resourceType": "Claim",
        "id": cid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/Claim|{PROFILE_VERSION}"
            ]
        },
        "status": "active",
        "type": {
            "coding": [
                {
                    "system": "http://terminology.hl7.org/CodeSystem/claim-type",
                    "code": "professional",
                }
            ]
        },
        "use": use_norm,
        "patient": {"reference": f"Patient/{patient_fhir_id}"},
        "provider": {"identifier": {"value": facility_id}},
        "priority": {"coding": [{"code": "normal"}]},
        "diagnosis": diagnosis_fhir,
        "item": item_fhir,
        "total": {"value": float(net), "currency": "AED"},
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/gross-aed",
                "valueString": str(gross),
            },
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/patient-share-aed",
                "valueString": str(patient_share),
            },
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/net-aed",
                "valueString": str(net),
            },
        ],
    }
    if encounter_fhir_id:
        # Supporting info pointer — encounter this claim is about
        resource["supportingInfo"] = [
            {
                "sequence": 1,
                "category": {"coding": [{"code": "info"}]},
                "valueReference": {"reference": f"Encounter/{encounter_fhir_id}"},
            }
        ]
    if insurer_payer_code:
        resource["insurer"] = {"identifier": {"value": insurer_payer_code}}
    if case_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/case-id",
                "valueString": str(case_id),
            }
        )
    if authorization_request_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/authorization-request-id",
                "valueString": str(authorization_request_id),
            }
        )
    return resource


def build_claim_response_fhir(
    *,
    claim_fhir_id: str,
    outcome: str,
    use: str = "preauthorization",
    disposition: str | None = None,
    item_adjudications: list[dict[str, Any]] | None = None,
    denial_code: str | None = None,
    authorization_request_id: str | None = None,
    rule_ids: list[str] | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    WP-36 ClaimResponse.
    outcome: complete | partial | queued | error  (FHIR)
    We also carry Medexa decision in extension: Approved|PartiallyApproved|Denied|...
    """
    medexa = outcome
    fhir_outcome = {
        "Approved": "complete",
        "PartiallyApproved": "partial",
        "Denied": "complete",
        "MoreInformationRequired": "queued",
        "Pending": "queued",
        "complete": "complete",
        "partial": "partial",
        "queued": "queued",
        "error": "error",
    }.get(outcome, "complete")

    resource: dict[str, Any] = {
        "resourceType": "ClaimResponse",
        "id": fhir_id or str(uuid4()),
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/ClaimResponse|{PROFILE_VERSION}"
            ]
        },
        "status": "active",
        "type": {
            "coding": [
                {
                    "system": "http://terminology.hl7.org/CodeSystem/claim-type",
                    "code": "professional",
                }
            ]
        },
        "use": use if use in {"preauthorization", "claim"} else "preauthorization",
        "request": {"reference": f"Claim/{claim_fhir_id}"},
        "outcome": fhir_outcome,
        "disposition": disposition or medexa,
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/payer-decision",
                "valueString": medexa,
            }
        ],
    }
    if denial_code:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/denial-code",
                "valueString": denial_code,
            }
        )
    if authorization_request_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/authorization-request-id",
                "valueString": str(authorization_request_id),
            }
        )
    if rule_ids:
        # Agentic lineage: which rules decided (not the LLM)
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/rule-ids",
                "valueString": ",".join(rule_ids),
            }
        )
    if item_adjudications:
        resource["item"] = item_adjudications
    return resource
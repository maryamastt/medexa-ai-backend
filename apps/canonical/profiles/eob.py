"""WP-38 — ExplanationOfBenefit + PaymentReconciliation builders."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION


def build_eob_fhir(
    *,
    patient_fhir_id: str,
    claim_fhir_id: str | None = None,
    insurer_payer_code: str | None = None,
    outcome: str = "complete",
    lines: list[dict[str, Any]] | None = None,
    billed_total: str = "0.00",
    allowed_total: str = "0.00",
    paid_total: str = "0.00",
    patient_share_total: str = "0.00",
    remittance_id: str | None = None,
    case_id: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    lines: [{
      sequence?, code, system?,
      billed, allowed, paid, patientShare,
      denialCode?, denialDisplay?
    }, ...]
    Money fields are AED strings — Medexa money is never free-float invent.
    """
    eid = fhir_id or str(uuid4())
    item_fhir: list[dict[str, Any]] = []
    for i, line in enumerate(lines or [], start=1):
        code = line.get("code")
        if isinstance(code, dict):
            system = code.get("system") or "CPT"
            value = code.get("code")
            display = code.get("display")
        else:
            system = line.get("system") or "CPT"
            value = code
            display = line.get("display")

        billed = str(line.get("billed") or line.get("billedAed") or "0.00")
        allowed = str(line.get("allowed") or line.get("allowedAed") or "0.00")
        paid = str(line.get("paid") or line.get("paidAed") or "0.00")
        share = str(
            line.get("patientShare")
            or line.get("patient_share")
            or line.get("patientShareAed")
            or "0.00"
        )
        denial = line.get("denialCode") or line.get("denial_code")

        row: dict[str, Any] = {
            "sequence": int(line.get("sequence") or i),
            "productOrService": {
                "coding": [
                    {
                        "system": system,
                        "code": str(value or ""),
                        "display": display or str(value or ""),
                    }
                ]
            },
            "adjudication": [
                {"category": {"coding": [{"code": "submitted"}]}, "amount": {"value": float(billed), "currency": "AED"}},
                {"category": {"coding": [{"code": "benefit"}]}, "amount": {"value": float(allowed), "currency": "AED"}},
                {"category": {"coding": [{"code": "paid"}]}, "amount": {"value": float(paid), "currency": "AED"}},
                {"category": {"coding": [{"code": "patientpay"}]}, "amount": {"value": float(share), "currency": "AED"}},
            ],
            "extension": [
                {"url": "https://medexa.ae/fhir/StructureDefinition/billed-aed", "valueString": billed},
                {"url": "https://medexa.ae/fhir/StructureDefinition/allowed-aed", "valueString": allowed},
                {"url": "https://medexa.ae/fhir/StructureDefinition/paid-aed", "valueString": paid},
                {"url": "https://medexa.ae/fhir/StructureDefinition/patient-share-aed", "valueString": share},
            ],
        }
        if denial:
            row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/denial-code",
                    "valueString": str(denial),
                }
            )
            if line.get("denialDisplay"):
                row["extension"].append(
                    {
                        "url": "https://medexa.ae/fhir/StructureDefinition/denial-display",
                        "valueString": str(line.get("denialDisplay")),
                    }
                )
        item_fhir.append(row)

    resource: dict[str, Any] = {
        "resourceType": "ExplanationOfBenefit",
        "id": eid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/ExplanationOfBenefit|{PROFILE_VERSION}"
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
        "use": "claim",
        "patient": {"reference": f"Patient/{patient_fhir_id}"},
        "outcome": outcome if outcome in {"queued", "complete", "error", "partial"} else "complete",
        "item": item_fhir,
        "total": [
            {"category": {"coding": [{"code": "submitted"}]}, "amount": {"value": float(billed_total), "currency": "AED"}},
            {"category": {"coding": [{"code": "benefit"}]}, "amount": {"value": float(allowed_total), "currency": "AED"}},
            {"category": {"coding": [{"code": "paid"}]}, "amount": {"value": float(paid_total), "currency": "AED"}},
            {"category": {"coding": [{"code": "patientpay"}]}, "amount": {"value": float(patient_share_total), "currency": "AED"}},
        ],
        "extension": [
            {"url": "https://medexa.ae/fhir/StructureDefinition/billed-aed", "valueString": str(billed_total)},
            {"url": "https://medexa.ae/fhir/StructureDefinition/allowed-aed", "valueString": str(allowed_total)},
            {"url": "https://medexa.ae/fhir/StructureDefinition/paid-aed", "valueString": str(paid_total)},
            {"url": "https://medexa.ae/fhir/StructureDefinition/patient-share-aed", "valueString": str(patient_share_total)},
        ],
    }
    if claim_fhir_id:
        resource["claim"] = {"reference": f"Claim/{claim_fhir_id}"}
    if insurer_payer_code:
        resource["insurer"] = {"identifier": {"value": insurer_payer_code}}
    if remittance_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/remittance-id",
                "valueString": str(remittance_id),
            }
        )
    if case_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/case-id",
                "valueString": str(case_id),
            }
        )
    return resource


def build_payment_reconciliation_fhir(
    *,
    payment_amount: str,
    payment_date: str | None = None,
    payment_identifier: str | None = None,
    payer_code: str | None = None,
    detail: list[dict[str, Any]] | None = None,
    remittance_id: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    detail: [{claimFhirId?, eobFhirId?, amount, responseId?}, ...]
    Header money must equal sum(detail.amount) within epsilon — enforced in invariant.
    """
    pid = fhir_id or str(uuid4())
    detail_fhir: list[dict[str, Any]] = []
    for i, d in enumerate(detail or [], start=1):
        amt = str(d.get("amount") or d.get("paidAed") or "0.00")
        row: dict[str, Any] = {
            "identifier": {"value": str(d.get("responseId") or d.get("id") or i)},
            "amount": {"value": float(amt), "currency": "AED"},
            "extension": [
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/paid-aed",
                    "valueString": amt,
                }
            ],
        }
        if d.get("claimFhirId") or d.get("claim_fhir_id"):
            cid = str(d.get("claimFhirId") or d.get("claim_fhir_id")).replace("Claim/", "")
            row["request"] = {"reference": f"Claim/{cid}"}
        if d.get("eobFhirId") or d.get("eob_fhir_id"):
            eid = str(d.get("eobFhirId") or d.get("eob_fhir_id")).replace(
                "ExplanationOfBenefit/", ""
            )
            row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/eob-id",
                    "valueString": eid,
                }
            )
        detail_fhir.append(row)

    resource: dict[str, Any] = {
        "resourceType": "PaymentReconciliation",
        "id": pid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/PaymentReconciliation|{PROFILE_VERSION}"
            ]
        },
        "status": "active",
        "outcome": "complete",
        "paymentAmount": {"value": float(payment_amount), "currency": "AED"},
        "detail": detail_fhir,
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/paid-aed",
                "valueString": str(payment_amount),
            }
        ],
    }
    if payment_date:
        resource["paymentDate"] = payment_date
    if payment_identifier:
        resource["paymentIdentifier"] = {"value": payment_identifier}
    if payer_code:
        resource["paymentIssuer"] = {"identifier": {"value": payer_code}}
    if remittance_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/remittance-id",
                "valueString": str(remittance_id),
            }
        )
    return resource
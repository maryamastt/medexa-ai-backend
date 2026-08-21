"""WP-34 — CoverageEligibilityRequest / CoverageEligibilityResponse builders."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION


def build_coverage_eligibility_request_fhir(
    *,
    patient_fhir_id: str,
    coverage_fhir_id: str,
    visit_id: str,
    department: str,
    service_date: str | None = None,
    items: list[dict[str, Any]] | None = None,
    facility_id: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    What Medexa *asks* the payer (or rules engine).

    items: optional [{code, system?, display?}, ...] — procedures being checked.
    """
    rid = fhir_id or str(uuid4())
    item_fhir: list[dict[str, Any]] = []
    for i, it in enumerate(items or [], start=1):
        code = it.get("code")
        if isinstance(code, dict):
            system = code.get("system") or "CPT"
            value = code.get("code")
            display = code.get("display")
        else:
            system = it.get("system") or "CPT"
            value = code
            display = it.get("display")
        if not value:
            continue
        item_fhir.append(
            {
                "sequence": i,
                "productOrService": {
                    "coding": [
                        {
                            "system": system,
                            "code": str(value),
                            "display": display or str(value),
                        }
                    ]
                },
            }
        )

    resource: dict[str, Any] = {
        "resourceType": "CoverageEligibilityRequest",
        "id": rid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/"
                f"CoverageEligibilityRequest|{PROFILE_VERSION}"
            ]
        },
        "status": "active",
        "purpose": ["benefits", "validation"],
        "patient": {"reference": f"Patient/{patient_fhir_id}"},
        "insurance": [
            {
                "focal": True,
                "coverage": {"reference": f"Coverage/{coverage_fhir_id}"},
            }
        ],
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/visit-id",
                "valueString": str(visit_id),
            },
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/department",
                "valueString": str(department),
            },
        ],
    }
    if service_date:
        resource["servicedDate"] = service_date
    if facility_id:
        resource["provider"] = {"identifier": {"value": facility_id}}
    if item_fhir:
        resource["item"] = item_fhir
    return resource


def build_coverage_eligibility_response_fhir(
    *,
    request_fhir_id: str | None,
    visit_id: str,
    department: str,
    outcome: str,
    patient_fhir_id: str | None = None,
    coverage_fhir_id: str | None = None,
    network_status: str = "Unknown",
    auth_required: bool | None = None,
    referral_required: bool | None = None,
    effective_from: str | None = None,
    effective_to: str | None = None,
    deductible_aed: str | None = None,
    deductible_remaining_aed: str | None = None,
    checks: list[dict[str, Any]] | None = None,
    benefits: list[dict[str, Any]] | None = None,
    verification_method: str = "rules",
    case_id: str | None = None,
    rule_ids: list[str] | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    What Medexa *stores* after eligibility runs (Group F agent later fills this).

    checks: [{type, result, detail?, ruleId?}, ...] — the four WP-54 checks.
    benefits: [{category, covered, copayAed?, coinsurancePct?, limitAed?, remainingAed?, note?}]
    outcome: Eligible | NotEligible | Ambiguous | Pending | Bypassed
    """
    rid = fhir_id or str(uuid4())
    disposition = outcome

    insurance: dict[str, Any] = {"inforce": True}
    if coverage_fhir_id:
        insurance["coverage"] = {"reference": f"Coverage/{coverage_fhir_id}"}
    if effective_from or effective_to:
        period: dict[str, str] = {}
        if effective_from:
            period["start"] = effective_from
        if effective_to:
            period["end"] = effective_to
        insurance["benefitPeriod"] = period

    # Per-item benefit mirror (FHIR item[]) + Medexa extensions for the four checks
    item_fhir: list[dict[str, Any]] = []
    for i, b in enumerate(benefits or [], start=1):
        category = str(b.get("category") or "general")
        covered = bool(b.get("covered", False))
        benefit_row: dict[str, Any] = {
            "sequence": i,
            "category": {"coding": [{"code": category, "display": category}]},
            "excluded": not covered,
            "extension": [
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/benefit-covered",
                    "valueBoolean": covered,
                }
            ],
        }
        if b.get("copayAed") is not None or b.get("copay_aed") is not None:
            benefit_row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/copay-aed",
                    "valueString": str(b.get("copayAed") or b.get("copay_aed")),
                }
            )
        if b.get("coinsurancePct") is not None or b.get("coinsurance_pct") is not None:
            benefit_row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/coinsurance-pct",
                    "valueString": str(
                        b.get("coinsurancePct") or b.get("coinsurance_pct")
                    ),
                }
            )
        if b.get("limitAed") is not None or b.get("limit_aed") is not None:
            benefit_row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/limit-aed",
                    "valueString": str(b.get("limitAed") or b.get("limit_aed")),
                }
            )
        if b.get("remainingAed") is not None or b.get("remaining_aed") is not None:
            benefit_row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/remaining-aed",
                    "valueString": str(b.get("remainingAed") or b.get("remaining_aed")),
                }
            )
        if b.get("note"):
            benefit_row["extension"].append(
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/benefit-note",
                    "valueString": str(b.get("note")),
                }
            )
        item_fhir.append(benefit_row)

    check_exts: list[dict[str, Any]] = []
    for c in checks or []:
        ctype = str(c.get("type") or c.get("check_type") or "")
        result = str(c.get("result") or "")
        detail = c.get("detail") or c.get("evidence") or c.get("failureReason") or ""
        rule_id = c.get("ruleId") or c.get("rule_id") or ""
        check_exts.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/eligibility-check",
                "extension": [
                    {"url": "type", "valueString": ctype},
                    {"url": "result", "valueString": result},
                    {"url": "detail", "valueString": str(detail)},
                    {"url": "ruleId", "valueString": str(rule_id)},
                ],
            }
        )

    extensions: list[dict[str, Any]] = [
        {
            "url": "https://medexa.ae/fhir/StructureDefinition/visit-id",
            "valueString": str(visit_id),
        },
        {
            "url": "https://medexa.ae/fhir/StructureDefinition/department",
            "valueString": str(department),
        },
        {
            "url": "https://medexa.ae/fhir/StructureDefinition/eligibility-outcome",
            "valueString": disposition,
        },
        {
            "url": "https://medexa.ae/fhir/StructureDefinition/network-status",
            "valueString": network_status,
        },
        {
            "url": "https://medexa.ae/fhir/StructureDefinition/verification-method",
            "valueString": verification_method,
        },
        *check_exts,
    ]
    if auth_required is not None:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/auth-required",
                "valueBoolean": bool(auth_required),
            }
        )
    if referral_required is not None:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/referral-required",
                "valueBoolean": bool(referral_required),
            }
        )
    if deductible_aed is not None:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/deductible-aed",
                "valueString": str(deductible_aed),
            }
        )
    if deductible_remaining_aed is not None:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/deductible-remaining-aed",
                "valueString": str(deductible_remaining_aed),
            }
        )
    if case_id:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/case-id",
                "valueString": str(case_id),
            }
        )
    if rule_ids:
        extensions.append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/rule-ids",
                "valueString": ",".join(rule_ids),
            }
        )

    resource: dict[str, Any] = {
        "resourceType": "CoverageEligibilityResponse",
        "id": rid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/"
                f"CoverageEligibilityResponse|{PROFILE_VERSION}"
            ]
        },
        "status": "active",
        "purpose": ["benefits", "validation"],
        "outcome": _fhir_outcome(disposition),
        "disposition": disposition,
        "insurance": [insurance],
        "extension": extensions,
    }
    if patient_fhir_id:
        resource["patient"] = {"reference": f"Patient/{patient_fhir_id}"}
    if request_fhir_id:
        resource["request"] = {
            "reference": f"CoverageEligibilityRequest/{request_fhir_id}"
        }
    if item_fhir:
        resource["insurance"][0]["item"] = item_fhir
    return resource


def _fhir_outcome(medexa_outcome: str) -> str:
    """Map Medexa five outcomes → FHIR CoverageEligibilityResponse.outcome."""
    key = medexa_outcome.replace("_", "").replace("-", "").lower()
    return {
        "eligible": "complete",
        "noteligible": "complete",
        "ambiguous": "partial",
        "pending": "queued",
        "bypassed": "complete",
        "complete": "complete",
        "error": "error",
        "partial": "partial",
        "queued": "queued",
    }.get(key, "complete")

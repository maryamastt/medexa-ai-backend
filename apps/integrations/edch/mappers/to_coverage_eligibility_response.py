"""WP-46 — CoverageEligibilityResponse projection (WP-34 canonical fields)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from django.utils import timezone

from apps.common.enums import (
    EligibilityCheckType,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    NetworkStatus,
)
from apps.integrations.edch.parsers.eligibility_response import ParsedEligibilityResponse


@dataclass(slots=True)
class CheckProjection:
    check_type: str
    result: str
    detail: str = ""


@dataclass(slots=True)
class EligibilityCanonical:
    outcome: str
    status: str
    network_status: str
    effective_from: date | None
    effective_to: date | None
    deductible_aed: Decimal | None
    deductible_remaining_aed: Decimal | None
    referral_required: bool | None
    auth_required: bool | None
    uncertain_fields: list[str]
    items: list[CheckProjection]
    fhir: dict[str, Any]
    fhir_id: str
    needs_review: bool = False

    def __repr__(self) -> str:
        return (
            f"EligibilityCanonical(outcome={self.outcome!r}, status={self.status!r}, "
            f"network_status={self.network_status!r}, items={len(self.items)}, "
            f"needs_review={self.needs_review})"
        )


def _hint_result(text: str) -> str | None:
    lowered = (text or "").strip().lower()
    if lowered in {"pass", "yes", "true", "eligible", "active"}:
        return EligibilityItemResult.PASS
    if lowered in {"fail", "no", "false", "noteligible", "not eligible", "ineligible"}:
        return EligibilityItemResult.FAIL
    if lowered in {"ambiguous", "unknown", "review"}:
        return EligibilityItemResult.AMBIGUOUS
    return None


def _network(parsed: ParsedEligibilityResponse) -> str:
    text = (parsed.network or "").lower()
    if "out" in text:
        return NetworkStatus.OUT_OF_NETWORK
    if "in" in text:
        return NetworkStatus.IN_NETWORK
    return NetworkStatus.UNKNOWN


def _money(amount: Decimal | None) -> dict[str, Any] | None:
    if amount is None:
        return None
    return {"value": float(amount), "currency": "AED"}


def _benefit_type(code: str) -> dict[str, Any]:
    return {
        "coding": [
            {
                "system": "http://terminology.hl7.org/CodeSystem/benefit-type",
                "code": code,
            }
        ],
        "text": code,
    }


def _item_benefits(parsed_benefit) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    copay = _money(parsed_benefit.copay_aed)
    if copay:
        rows.append({"type": _benefit_type("copay"), "allowedMoney": copay})
    if parsed_benefit.coinsurance_pct is not None:
        rows.append(
            {
                "type": _benefit_type("copaypercent"),
                "allowedUnsignedInt": int(parsed_benefit.coinsurance_pct),
            }
        )
    limit = _money(parsed_benefit.limit_aed)
    if limit:
        rows.append({"type": _benefit_type("benefit"), "allowedMoney": limit})
    remaining = _money(parsed_benefit.remaining_aed)
    if remaining:
        rows.append({"type": {"text": "remaining"}, "allowedMoney": remaining})
    return rows


def build_coverage_eligibility_response_fhir(
    parsed: ParsedEligibilityResponse,
    *,
    correlation_id: str,
    fhir_id: str,
    outcome: str,
    status: str,
    network: str,
    procedure_code: str = "",
    service_date: date | None = None,
    patient_id: str | None = None,
    coverage_id: str | None = None,
    case_id: str | None = None,
    payer_code: str = "",
    payer_name: str = "",
    request_id: str | None = None,
) -> dict[str, Any]:
    """
    FHIR R4 CoverageEligibilityResponse. No MemberID / EmiratesID.
    """
    fhir_status = "active" if status == EligibilityStatus.COMPLETED else "draft"
    if status == EligibilityStatus.AMBIGUOUS:
        fhir_status = "draft"
    fhir_outcome = "complete" if status == EligibilityStatus.COMPLETED else "queued"
    if status == EligibilityStatus.AMBIGUOUS:
        fhir_outcome = "partial"

    network_text = ""
    if network == NetworkStatus.IN_NETWORK:
        network_text = "in"
    elif network == NetworkStatus.OUT_OF_NETWORK:
        network_text = "out"

    items: list[dict[str, Any]] = []
    deductible = _money(parsed.deductible_aed)
    remaining_ded = _money(parsed.deductible_remaining_aed)
    if deductible or remaining_ded:
        deductible_benefits = []
        if deductible:
            deductible_benefits.append(
                {"type": _benefit_type("deductible"), "allowedMoney": deductible}
            )
        if remaining_ded:
            deductible_benefits.append(
                {"type": {"text": "remaining"}, "allowedMoney": remaining_ded}
            )
        items.append(
            {
                "category": {"text": "deductible"},
                "excluded": False,
                "benefit": deductible_benefits,
            }
        )
    for benefit in parsed.benefits:
        item: dict[str, Any] = {
            "category": {"text": benefit.category},
            "excluded": not benefit.covered,
            "benefit": _item_benefits(benefit),
        }
        if network_text:
            item["network"] = {"text": network_text}
        if parsed.auth_required is not None:
            item["authorizationRequired"] = parsed.auth_required
        if parsed.referral_required:
            item["modifier"] = [{"text": "referral-required"}]
        if procedure_code:
            item["productOrService"] = {"text": procedure_code}
        items.append(item)

    insurance: dict[str, Any] = {
        "inforce": parsed.eligible is not False,
        "item": items,
    }
    if coverage_id:
        insurance["coverage"] = {"reference": f"Coverage/{coverage_id}"}
    period: dict[str, str] = {}
    if parsed.effective_from:
        period["start"] = parsed.effective_from.isoformat()
    if parsed.effective_to:
        period["end"] = parsed.effective_to.isoformat()
    if period:
        insurance["benefitPeriod"] = period

    resource: dict[str, Any] = {
        "resourceType": "CoverageEligibilityResponse",
        "id": fhir_id,
        "identifier": [
            {
                "system": "https://fhir.medexa.ai/identifier/edch-correlation-id",
                "value": correlation_id,
            }
        ],
        "status": fhir_status,
        "purpose": ["validation", "benefits"],
        "created": timezone.now().date().isoformat(),
        "outcome": fhir_outcome,
        "disposition": outcome,
        "insurance": [insurance],
    }
    if patient_id:
        resource["patient"] = {"reference": f"Patient/{patient_id}"}
    if request_id:
        resource["request"] = {
            "reference": f"CoverageEligibilityRequest/{request_id}"
        }
    if case_id:
        resource["requestor"] = {"reference": f"Claim/{case_id}"}
    if payer_code or payer_name:
        insurer: dict[str, Any] = {"type": "Organization"}
        if payer_code:
            insurer["identifier"] = {
                "system": "https://fhir.medexa.ai/identifier/payer-code",
                "value": payer_code,
            }
        if payer_name:
            insurer["display"] = payer_name
        resource["insurer"] = insurer
    as_of = service_date or parsed.service_date
    if as_of:
        resource["servicedDate"] = as_of.isoformat()
    return resource


def to_coverage_eligibility_response(
    parsed: ParsedEligibilityResponse,
    *,
    correlation_id: str,
    procedure_code: str = "",
    service_date: date | None = None,
    patient_id: str | None = None,
    coverage_id: str | None = None,
    case_id: str | None = None,
    payer_code: str = "",
    payer_name: str = "",
    request_id: str | None = None,
) -> EligibilityCanonical:
    uncertain = sorted(str(k) for k in parsed.residual)
    unique_members = {
        (m.member_id or m.emirates_id)
        for m in parsed.members
        if m.member_id or m.emirates_id
    }
    multi = len(unique_members) > 1
    if multi:
        uncertain.append("multiple_members")

    membership = _hint_result(parsed.check_hints.get("membership", ""))
    if membership is None:
        if parsed.eligible is True:
            membership = EligibilityItemResult.PASS
        elif parsed.eligible is False:
            membership = EligibilityItemResult.FAIL
        else:
            membership = EligibilityItemResult.AMBIGUOUS
            uncertain.append("membership")

    coverage = _hint_result(parsed.check_hints.get("coverage_validity", ""))
    as_of = service_date or parsed.service_date
    if coverage is None:
        if parsed.effective_from or parsed.effective_to:
            ok = True
            if as_of and parsed.effective_from and as_of < parsed.effective_from:
                ok = False
            if as_of and parsed.effective_to and as_of > parsed.effective_to:
                ok = False
            coverage = EligibilityItemResult.PASS if ok else EligibilityItemResult.FAIL
        else:
            coverage = EligibilityItemResult.AMBIGUOUS
            uncertain.append("coverage_validity")

    demographic = _hint_result(parsed.check_hints.get("demographic_match", ""))
    if demographic is None:
        if multi:
            demographic = EligibilityItemResult.AMBIGUOUS
        elif unique_members:
            demographic = EligibilityItemResult.PASS
        else:
            demographic = EligibilityItemResult.AMBIGUOUS
            uncertain.append("demographic_match")

    procedure = _hint_result(parsed.check_hints.get("procedure_coverage", ""))
    if procedure is None:
        if parsed.benefits:
            code = (procedure_code or "").lower()
            matching = [
                b
                for b in parsed.benefits
                if not code
                or code in (b.category or "").lower()
                or code in (b.note or "").lower()
            ]
            pool = matching or parsed.benefits
            if any(b.covered for b in pool):
                procedure = EligibilityItemResult.PASS
            elif pool and all(not b.covered for b in pool):
                procedure = EligibilityItemResult.FAIL
            else:
                procedure = EligibilityItemResult.AMBIGUOUS
        else:
            procedure = EligibilityItemResult.AMBIGUOUS
            uncertain.append("procedure_coverage")

    network = _network(parsed)
    if network == NetworkStatus.UNKNOWN:
        uncertain.append("network_status")
    if parsed.deductible_aed is None:
        uncertain.append("deductible_aed")
    if parsed.referral_required is None:
        uncertain.append("referral_required")
    if parsed.auth_required is None:
        uncertain.append("auth_required")

    items = [
        CheckProjection(EligibilityCheckType.MEMBERSHIP, membership, "EDCH membership"),
        CheckProjection(
            EligibilityCheckType.COVERAGE_VALIDITY, coverage, "EDCH coverage period"
        ),
        CheckProjection(
            EligibilityCheckType.DEMOGRAPHIC_MATCH,
            demographic,
            "multiple members" if multi else "EDCH member match",
        ),
        CheckProjection(
            EligibilityCheckType.PROCEDURE_COVERAGE, procedure, "EDCH benefit / procedure"
        ),
    ]

    needs_review = multi or demographic == EligibilityItemResult.AMBIGUOUS
    if multi:
        outcome = EligibilityOutcome.AMBIGUOUS
        status = EligibilityStatus.AMBIGUOUS
    elif parsed.eligible is False or membership == EligibilityItemResult.FAIL:
        outcome = EligibilityOutcome.NOT_ELIGIBLE
        status = EligibilityStatus.COMPLETED
    elif parsed.eligible is True or membership == EligibilityItemResult.PASS:
        outcome = EligibilityOutcome.ELIGIBLE
        status = EligibilityStatus.COMPLETED
    else:
        outcome = EligibilityOutcome.PENDING
        status = EligibilityStatus.CHECKING

    fhir_id = f"cer-{correlation_id}"
    fhir = build_coverage_eligibility_response_fhir(
        parsed,
        correlation_id=correlation_id,
        fhir_id=fhir_id,
        outcome=outcome,
        status=status,
        network=network,
        procedure_code=procedure_code,
        service_date=service_date,
        patient_id=patient_id,
        coverage_id=coverage_id,
        case_id=case_id,
        payer_code=payer_code,
        payer_name=payer_name,
        request_id=request_id,
    )
    return EligibilityCanonical(
        outcome=outcome,
        status=status,
        network_status=network,
        effective_from=parsed.effective_from,
        effective_to=parsed.effective_to,
        deductible_aed=parsed.deductible_aed,
        deductible_remaining_aed=parsed.deductible_remaining_aed,
        referral_required=parsed.referral_required,
        auth_required=parsed.auth_required,
        uncertain_fields=list(dict.fromkeys(uncertain)),
        items=items,
        fhir=fhir,
        fhir_id=fhir_id,
        needs_review=needs_review,
    )

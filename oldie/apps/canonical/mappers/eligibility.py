"""WP-34 CoverageEligibilityRequest/Response ↔ eligibility_* tables ↔ API."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.canonical.ports import FhirResource
from apps.claims.models import Case
from apps.common.enums import (
    EligibilityCheckType,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    NetworkStatus,
)
from apps.eligibility.models import (
    EligibilityBenefit,
    EligibilityCheck,
    EligibilityCheckItem,
)
from apps.encounters.models import Visit


def _ext(resource: Mapping[str, Any], suffix: str) -> Any:
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return (
                ext.get("valueString")
                if "valueString" in ext
                else ext.get("valueBoolean")
                if "valueBoolean" in ext
                else ext.get("valueDecimal")
            )
    return None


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


def _money(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None


# API Spec names → DB EligibilityCheckType
_CHECK_TYPE_MAP = {
    "membership_active": EligibilityCheckType.MEMBERSHIP,
    "membership": EligibilityCheckType.MEMBERSHIP,
    "coverage_valid_on_service_date": EligibilityCheckType.COVERAGE_VALIDITY,
    "coverage_validity": EligibilityCheckType.COVERAGE_VALIDITY,
    "demographic_match": EligibilityCheckType.DEMOGRAPHIC_MATCH,
    "procedure_covered": EligibilityCheckType.PROCEDURE_COVERAGE,
    "procedure_coverage": EligibilityCheckType.PROCEDURE_COVERAGE,
}

_RESULT_MAP = {
    "pass": EligibilityItemResult.PASS,
    "fail": EligibilityItemResult.FAIL,
    "ambiguous": EligibilityItemResult.AMBIGUOUS,
    # API Spec PENDING has no DB enum — fail-closed: treat as Ambiguous (not Pass)
    "pending": EligibilityItemResult.AMBIGUOUS,
}

_OUTCOME_MAP = {
    "eligible": EligibilityOutcome.ELIGIBLE,
    "noteligible": EligibilityOutcome.NOT_ELIGIBLE,
    "not_eligible": EligibilityOutcome.NOT_ELIGIBLE,
    "ambiguous": EligibilityOutcome.AMBIGUOUS,
    "pending": EligibilityOutcome.PENDING,
    "bypassed": EligibilityOutcome.BYPASSED,
}

_NETWORK_MAP = {
    "in_network": NetworkStatus.IN_NETWORK,
    "in-network": NetworkStatus.IN_NETWORK,
    "out_of_network": NetworkStatus.OUT_OF_NETWORK,
    "out-of-network": NetworkStatus.OUT_OF_NETWORK,
    "unknown": NetworkStatus.UNKNOWN,
}


def _norm_key(value: str) -> str:
    return value.replace(" ", "_").replace("-", "_").lower()


def put_eligibility_request_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Persist a Draft eligibility_check keyed by visit (WP-168).
    Request alone does not invent an Eligible outcome — fail-closed Draft.
    """
    fhir_id = str(resource.get("id") or "")
    visit_raw = _ext(resource, "visit-id")
    department = str(_ext(resource, "department") or "")
    if not visit_raw:
        raise ValueError("CoverageEligibilityRequest requires visit-id")
    if not department:
        raise ValueError("CoverageEligibilityRequest requires department")

    visit = Visit.objects.filter(tenant_id=tenant_id, id=visit_raw).first()
    if visit is None:
        raise ValueError("Visit not found for CoverageEligibilityRequest")

    with transaction.atomic():
        check = EligibilityCheck.objects.create(
            tenant_id=tenant_id,
            visit=visit,
            department=department,
            outcome=EligibilityOutcome.PENDING,
            status=EligibilityStatus.CHECKING,
            verification_method="pending",
            network_status=NetworkStatus.UNKNOWN,
            requested_at=timezone.now(),
        )

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(check.id)
    out["_display_id"] = f"ELR-{str(check.id).replace('-', '')[:8].upper()}"
    out["_eligibility_check_id"] = str(check.id)
    return out


def put_eligibility_response_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Write CoverageEligibilityResponse → eligibility_check + items + benefits.
    Stamps fhir_coverageeligibilityresponse_id (BIG 4 column).
    """
    fhir_id = str(resource.get("id") or "")
    visit_raw = _ext(resource, "visit-id")
    department = str(_ext(resource, "department") or "")
    outcome_raw = str(
        _ext(resource, "eligibility-outcome") or resource.get("disposition") or "Pending"
    )
    if not visit_raw:
        raise ValueError("CoverageEligibilityResponse requires visit-id")

    visit = Visit.objects.filter(tenant_id=tenant_id, id=visit_raw).first()
    if visit is None:
        raise ValueError("Visit not found for CoverageEligibilityResponse")

    outcome = _OUTCOME_MAP.get(_norm_key(outcome_raw), EligibilityOutcome.PENDING)
    network_raw = str(_ext(resource, "network-status") or "Unknown")
    network = _NETWORK_MAP.get(_norm_key(network_raw), NetworkStatus.UNKNOWN)
    method = str(_ext(resource, "verification-method") or "rules")

    insurance = (resource.get("insurance") or [{}])[0]
    period = insurance.get("benefitPeriod") or {} if isinstance(insurance, dict) else {}
    effective_from = _parse_date(period.get("start"))
    effective_to = _parse_date(period.get("end"))

    auth_req = _ext(resource, "auth-required")
    ref_req = _ext(resource, "referral-required")
    deductible = _money(_ext(resource, "deductible-aed"))
    deductible_rem = _money(_ext(resource, "deductible-remaining-aed"))
    case_raw = _ext(resource, "case-id")

    case = None
    if case_raw:
        case = Case.objects.filter(tenant_id=tenant_id, id=case_raw).first()

    status = (
        EligibilityStatus.AMBIGUOUS
        if outcome == EligibilityOutcome.AMBIGUOUS
        else EligibilityStatus.COMPLETED
        if outcome
        in {
            EligibilityOutcome.ELIGIBLE,
            EligibilityOutcome.NOT_ELIGIBLE,
            EligibilityOutcome.BYPASSED,
        }
        else EligibilityStatus.CHECKING
    )

    with transaction.atomic():
        check = (
            EligibilityCheck.objects.filter(
                tenant_id=tenant_id, visit=visit, department=department
            )
            .order_by("-created_at")
            .first()
        )
        if check is None:
            check = EligibilityCheck(
                tenant_id=tenant_id,
                visit=visit,
                department=department or "unknown",
            )

        check.outcome = outcome
        check.status = status
        check.verification_method = method
        check.network_status = network
        check.effective_from = effective_from
        check.effective_to = effective_to
        check.deductible_aed = deductible
        check.deductible_remaining_aed = deductible_rem
        check.auth_required = bool(auth_req) if auth_req is not None else None
        check.referral_required = bool(ref_req) if ref_req is not None else None
        check.fhir_coverageeligibilityresponse_id = (
            f"CoverageEligibilityResponse/{fhir_id}"
        )
        check.completed_at = timezone.now()
        if case is not None:
            check.case = case
        if check.requested_at is None:
            check.requested_at = timezone.now()
        check.save()

        # Replace items/benefits for this snapshot (idempotent re-run)
        EligibilityCheckItem.objects.filter(
            tenant_id=tenant_id, eligibility_check=check
        ).delete()
        EligibilityBenefit.objects.filter(
            tenant_id=tenant_id, eligibility_check=check
        ).delete()

        for ext in resource.get("extension") or []:
            if not isinstance(ext, dict):
                continue
            if not str(ext.get("url", "")).endswith("eligibility-check"):
                continue
            nested = {n.get("url"): n for n in (ext.get("extension") or []) if isinstance(n, dict)}
            ctype_raw = str((nested.get("type") or {}).get("valueString") or "")
            result_raw = str((nested.get("result") or {}).get("valueString") or "")
            detail = (nested.get("detail") or {}).get("valueString")
            ctype = _CHECK_TYPE_MAP.get(_norm_key(ctype_raw))
            result = _RESULT_MAP.get(_norm_key(result_raw))
            if ctype is None or result is None:
                continue
            EligibilityCheckItem.objects.create(
                tenant_id=tenant_id,
                eligibility_check=check,
                check_type=ctype,
                result=result,
                detail=str(detail) if detail else None,
            )

        items = []
        if isinstance(insurance, dict):
            items = insurance.get("item") or []
        for it in items:
            if not isinstance(it, dict):
                continue
            cat_coding = (it.get("category") or {}).get("coding") or [{}]
            category = str((cat_coding[0] or {}).get("code") or "general")
            covered = True
            copay = coins = lim = rem = note = None
            for e in it.get("extension") or []:
                if not isinstance(e, dict):
                    continue
                url = str(e.get("url", ""))
                if url.endswith("benefit-covered"):
                    covered = bool(e.get("valueBoolean"))
                elif url.endswith("copay-aed"):
                    copay = _money(e.get("valueString"))
                elif url.endswith("coinsurance-pct"):
                    coins = _money(e.get("valueString"))
                elif url.endswith("limit-aed"):
                    lim = _money(e.get("valueString"))
                elif url.endswith("remaining-aed"):
                    rem = _money(e.get("valueString"))
                elif url.endswith("benefit-note"):
                    note = e.get("valueString")
            if "excluded" in it:
                covered = not bool(it.get("excluded"))
            EligibilityBenefit.objects.create(
                tenant_id=tenant_id,
                eligibility_check=check,
                category=category,
                covered=covered,
                copay_aed=copay,
                coinsurance_pct=coins,
                limit_aed=lim,
                remaining_aed=rem,
                note=str(note) if note else None,
            )

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(check.id)
    out["_display_id"] = f"ELG-{str(check.id).replace('-', '')[:8].upper()}"
    out["_outcome"] = outcome
    return out


def eligibility_request_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "CoverageEligibilityRequest",
        "fhirId": f"CoverageEligibilityRequest/{resource_or_meta.get('id')}",
        "eligibilityCheckId": resource_or_meta.get("_eligibility_check_id")
        or resource_or_meta.get("_row_id"),
        "patient": resource_or_meta.get("patient"),
        "insurance": resource_or_meta.get("insurance"),
        "servicedDate": resource_or_meta.get("servicedDate"),
    }


def eligibility_response_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "CoverageEligibilityResponse",
        "fhirId": f"CoverageEligibilityResponse/{resource_or_meta.get('id')}",
        "outcome": resource_or_meta.get("_outcome")
        or _ext(resource_or_meta, "eligibility-outcome")
        or resource_or_meta.get("disposition"),
        "rowId": resource_or_meta.get("_row_id"),
        "insurance": resource_or_meta.get("insurance"),
        "request": resource_or_meta.get("request"),
    }

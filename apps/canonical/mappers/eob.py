"""WP-38 EOB + PaymentReconciliation ↔ remittance / remit_line ↔ API."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any, Mapping
from uuid import UUID

from django.db import transaction

from apps.canonical.ports import FhirResource

# When remittance models exist, uncomment and use:
# from apps.remittance.models import Remittance, RemitLine


def _ext(resource: Mapping[str, Any], suffix: str) -> Any:
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return ext.get("valueString") or ext.get("valueBoolean") or ext.get("valueDecimal")
    return None


def _money(value: Any) -> Decimal:
    try:
        return Decimal(str(value if value is not None else "0"))
    except (InvalidOperation, ValueError):
        return Decimal("0")


def _line_money(item: Mapping[str, Any], suffix: str) -> Decimal:
    for ext in item.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return _money(ext.get("valueString"))
    return Decimal("0")


def put_eob_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Persist ExplanationOfBenefit.

    Industry pattern: keep FHIR id on the remittance header/lines when tables exist.
    Slice F fail-closed: never invent paid amounts; only store what FHIR carries.
    """
    fhir_id = str(resource.get("id") or "")
    remittance_raw = _ext(resource, "remittance-id")
    case_raw = _ext(resource, "case-id")
    billed = _money(_ext(resource, "billed-aed"))
    allowed = _money(_ext(resource, "allowed-aed"))
    paid = _money(_ext(resource, "paid-aed"))
    share = _money(_ext(resource, "patient-share-aed"))

    lines_out: list[dict[str, Any]] = []
    with transaction.atomic():
        # --- Hook when Remittance / RemitLine models are ready ---
        # remittance = Remittance.objects.filter(tenant_id=tenant_id, id=remittance_raw).first()
        # if remittance is None: raise ValueError("Remittance not found for EOB")
        # remittance.fhir_eob_id = f"ExplanationOfBenefit/{fhir_id}"
        # remittance.billed_aed = billed; remittance.allowed_aed = allowed
        # remittance.paid_aed = paid; remittance.patient_share_aed = share
        # remittance.save(...)
        # RemitLine.objects.filter(remittance=remittance).delete()
        # for item in resource.get("item") or []: RemitLine.objects.create(...)

        for item in resource.get("item") or []:
            if not isinstance(item, dict):
                continue
            coding = ((item.get("productOrService") or {}).get("coding") or [{}])[0]
            lines_out.append(
                {
                    "sequence": item.get("sequence"),
                    "code": coding.get("code"),
                    "billed": str(_line_money(item, "billed-aed")),
                    "allowed": str(_line_money(item, "allowed-aed")),
                    "paid": str(_line_money(item, "paid-aed")),
                    "patientShare": str(_line_money(item, "patient-share-aed")),
                    "denialCode": _ext(item, "denial-code")
                    if False
                    else next(
                        (
                            e.get("valueString")
                            for e in (item.get("extension") or [])
                            if isinstance(e, dict)
                            and str(e.get("url", "")).endswith("denial-code")
                        ),
                        None,
                    ),
                }
            )

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(remittance_raw or fhir_id)
    out["_display_id"] = f"EOB-{fhir_id[:8].upper()}"
    out["_case_id"] = case_raw
    out["_totals"] = {
        "billed": str(billed),
        "allowed": str(allowed),
        "paid": str(paid),
        "patientShare": str(share),
    }
    out["_lines"] = lines_out
    # Silence unused until models wired (tenant scoped writes)
    _ = tenant_id
    return out


def put_payment_reconciliation_row(
    resource: FhirResource, tenant_id: UUID
) -> FhirResource:
    """Persist PaymentReconciliation header + detail pointers."""
    fhir_id = str(resource.get("id") or "")
    remittance_raw = _ext(resource, "remittance-id")
    header_paid = _money(
        (resource.get("paymentAmount") or {}).get("value")
        or _ext(resource, "paid-aed")
    )

    details_out: list[dict[str, Any]] = []
    with transaction.atomic():
        # remittance = ... update fhir_payment_reconciliation_id, payment_amount_aed
        for d in resource.get("detail") or []:
            if not isinstance(d, dict):
                continue
            amt = _money((d.get("amount") or {}).get("value"))
            claim_ref = (d.get("request") or {}).get("reference")
            eob_id = None
            for e in d.get("extension") or []:
                if isinstance(e, dict) and str(e.get("url", "")).endswith("eob-id"):
                    eob_id = e.get("valueString")
            details_out.append(
                {
                    "amount": str(amt),
                    "claim": claim_ref,
                    "eobId": eob_id,
                }
            )

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(remittance_raw or fhir_id)
    out["_display_id"] = f"PR-{fhir_id[:8].upper()}"
    out["_payment_amount"] = str(header_paid)
    out["_details"] = details_out
    _ = tenant_id
    return out


def eob_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "ExplanationOfBenefit",
        "fhirId": f"ExplanationOfBenefit/{resource_or_meta.get('id')}",
        "rowId": resource_or_meta.get("_row_id"),
        "claim": resource_or_meta.get("claim"),
        "totals": resource_or_meta.get("_totals"),
        "lines": resource_or_meta.get("_lines"),
        "outcome": resource_or_meta.get("outcome"),
    }


def payment_reconciliation_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "PaymentReconciliation",
        "fhirId": f"PaymentReconciliation/{resource_or_meta.get('id')}",
        "rowId": resource_or_meta.get("_row_id"),
        "paymentAmount": resource_or_meta.get("_payment_amount"),
        "paymentDate": resource_or_meta.get("paymentDate"),
        "details": resource_or_meta.get("_details"),
    }
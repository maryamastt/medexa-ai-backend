"""WP-35/36 Claim + ClaimResponse ↔ Case / AuthorizationRequest ↔ API."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Mapping
from uuid import UUID

from django.db import transaction

from apps.canonical.ports import FhirResource
from apps.claims.models import Case, Diagnosis, DictCpt, DictIcd10cm, Patient, ServiceLine
from apps.common.enums import (
    ActivityCodeSystem,
    DecisionStatus,
    DiagnosisType,
)
from apps.preauth.models import AuthorizationRequest


def _ext(resource: Mapping[str, Any], suffix: str) -> Any:
    for ext in resource.get("extension") or []:
        if isinstance(ext, dict) and str(ext.get("url", "")).endswith(suffix):
            return ext.get("valueString") or ext.get("valueDecimal")
    return None


def put_claim_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """
    Persist Claim.
    - Always records fhir id on output.
    - If caseId present: refresh diagnosis/service_line from Claim (same as clinical coding).
    - use is stored in extension echo for API projection.
    """
    fhir_id = str(resource.get("id") or "")
    use = str(resource.get("use") or "claim")
    case_raw = _ext(resource, "case-id")
    patient_ref = (resource.get("patient") or {}).get("reference") or ""
    patient_fhir = patient_ref.replace("Patient/", "")

    patient = Patient.objects.filter(
        tenant_id=tenant_id, fhir_patient_id=f"Patient/{patient_fhir}"
    ).first()
    if patient is None:
        patient = Patient.objects.filter(tenant_id=tenant_id, id=patient_fhir).first()
    if patient is None:
        raise ValueError("Claim.patient not found")

    case = None
    if case_raw:
        case = Case.objects.filter(tenant_id=tenant_id, id=case_raw).first()
        if case is None:
            case = Case.objects.filter(tenant_id=tenant_id, case_ref=case_raw).first()

    # Pre-auth claims may exist before a billing case — validate-only path.
    if use == "claim" and case is None:
        raise ValueError("Claim.use=claim requires caseId")

    with transaction.atomic():
        if case is not None:
            # Refresh coding from this Claim snapshot
            Diagnosis.objects.filter(tenant_id=tenant_id, case=case).delete()
            for d in resource.get("diagnosis") or []:
                if not isinstance(d, dict):
                    continue
                coding = (
                    (d.get("diagnosisCodeableConcept") or {}).get("coding") or [{}]
                )[0]
                code = str(coding.get("code") or "")
                icd = DictIcd10cm.objects.filter(pk=code).first()
                if icd is None:
                    raise ValueError(f"Unknown ICD-10-CM code: {code}")
                dtype = DiagnosisType.PRINCIPAL
                if str(d.get("type") or "").lower() != "principal":
                    dtype = DiagnosisType.SECONDARY
                Diagnosis.objects.create(
                    tenant_id=tenant_id,
                    case=case,
                    code=icd,
                    description=str(coding.get("display") or icd.description),
                    type=dtype,
                    is_primary=(dtype == DiagnosisType.PRINCIPAL),
                    ordinal=int(d.get("sequence") or 1),
                )

            if not ServiceLine.objects.filter(case=case).exists():
                for it in resource.get("item") or []:
                    if not isinstance(it, dict):
                        continue
                    coding = ((it.get("productOrService") or {}).get("coding") or [{}])[0]
                    code = str(coding.get("code") or "")
                    cpt = DictCpt.objects.filter(pk=code).first()
                    if cpt is None:
                        raise ValueError(f"Unknown activity code: {code}")
                    net = Decimal(str((it.get("net") or {}).get("value") or 0))
                    qty = Decimal(str((it.get("quantity") or {}).get("value") or 1))
                    clin = ""
                    for ext in it.get("extension") or []:
                        if str(ext.get("url", "")).endswith("clinician-licence"):
                            clin = str(ext.get("valueString") or "")
                    ServiceLine.objects.create(
                        tenant_id=tenant_id,
                        case=case,
                        code=cpt,
                        code_system=ActivityCodeSystem.CPT,
                        description=str(coding.get("display") or cpt.description),
                        quantity=qty,
                        net_aed=net,
                        clinician_id=clin or "UNKNOWN",
                        requested_amount_aed=net,
                    )

            # Stamp a claim fhir id on case explanation channel (service_summary note)
            # Prefer a dedicated column when LLD adds one; for now keep pointer in summary tag.
            tag = f"[fhirClaim:{resource.get('use')}:{fhir_id}]"
            if tag not in (case.service_summary or ""):
                case.service_summary = f"{case.service_summary or ''} {tag}".strip()
                case.save(update_fields=["service_summary", "updated_at"])

        auth_raw = _ext(resource, "authorization-request-id")
        if auth_raw:
            auth = AuthorizationRequest.objects.filter(
                tenant_id=tenant_id, id=auth_raw
            ).first()
            # Claim (preauth) may be linked later; ClaimResponse mapper sets fhir id.

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(case.id) if case else fhir_id
    out["_display_id"] = (
        f"CLM-{str(case.id).replace('-', '')[:8].upper()}" if case else f"CLM-{fhir_id[:8].upper()}"
    )
    out["_use"] = use
    return out


_DECISION_MAP = {
    "Approved": DecisionStatus.APPROVED,
    "PartiallyApproved": DecisionStatus.PARTIALLY_APPROVED,
    "Denied": DecisionStatus.DENIED,
    "MoreInformationRequired": DecisionStatus.MORE_INFORMATION_REQUIRED,
    "Pending": DecisionStatus.PENDING,
}


def put_claim_response_row(resource: FhirResource, tenant_id: UUID) -> FhirResource:
    """WP-36: write payer/agent decision onto AuthorizationRequest when linked."""
    fhir_id = str(resource.get("id") or "")
    decision = str(_ext(resource, "payer-decision") or resource.get("disposition") or "Pending")
    auth_raw = _ext(resource, "authorization-request-id")
    if not auth_raw:
        raise ValueError("ClaimResponse requires authorization-request-id extension for Slice D")

    auth = AuthorizationRequest.objects.filter(tenant_id=tenant_id, id=auth_raw).first()
    if auth is None:
        raise ValueError("AuthorizationRequest not found for ClaimResponse")

    status = _DECISION_MAP.get(decision, DecisionStatus.PENDING)
    with transaction.atomic():
        auth.payer_decision = status
        auth.fhir_claimresponse_id = f"ClaimResponse/{fhir_id}"
        auth.save(update_fields=["payer_decision", "fhir_claimresponse_id", "updated_at"])

    out = dict(resource)
    out["id"] = fhir_id
    out["_row_id"] = str(auth.id)
    out["_display_id"] = f"CR-{str(auth.id).replace('-', '')[:8].upper()}"
    return out


def claim_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    """Lightweight API projection from FHIR Claim (plus mapper tags)."""
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "Claim",
        "use": resource_or_meta.get("_use") or resource_or_meta.get("use"),
        "fhirId": f"Claim/{resource_or_meta.get('id')}",
        "rowId": resource_or_meta.get("_row_id"),
        "patient": resource_or_meta.get("patient"),
        "diagnosis": resource_or_meta.get("diagnosis"),
        "item": resource_or_meta.get("item"),
        "total": resource_or_meta.get("total"),
    }


def claim_response_to_api(resource_or_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": resource_or_meta.get("_display_id") or resource_or_meta.get("id"),
        "resourceType": "ClaimResponse",
        "outcome": _ext(resource_or_meta, "payer-decision")
        or resource_or_meta.get("disposition"),
        "fhirId": f"ClaimResponse/{resource_or_meta.get('id')}",
        "request": resource_or_meta.get("request"),
        "rowId": resource_or_meta.get("_row_id"),
    }
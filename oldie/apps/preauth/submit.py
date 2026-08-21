"""
PA-6 + PA-7 — Submit path: HITL-accepted → Group D Claim(preauthorization) → rail.

BIG 4: approval ≠ transmit; Idempotency-Key; Claim.use=preauthorization;
BRVR blockers → SCRUB_BLOCKED (no Prior.Request duplicate).
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.claims.models import Patient
from apps.common.enums import SubmissionStatus
from apps.encounters.models import ServiceOrder
from apps.preauth.events import emit
from apps.preauth.fsm import assert_may_submit
from apps.preauth.models import AuthorizationRequest
from apps.preauth.rail import brvr_preflight, submit_prior_request
from apps.preauth.snapshot import freeze_order


@dataclass(frozen=True, slots=True)
class SubmitCommand:
    tenant_id: UUID
    order_id: UUID
    actor: str
    correlation_id: str
    idempotency_key: str
    disposition: str = "PRODUCTION"


@dataclass(frozen=True, slots=True)
class SubmitResult:
    authorization_request_id: UUID
    submission_status: str
    claim_fhir_id: str | None
    rail_ref: str | None
    scrub_blocked: bool
    duplicate: bool
    error: str | None


def _meta_submit(auth: AuthorizationRequest) -> dict | None:
    for item in auth.top_factors or []:
        if isinstance(item, dict) and "_submit" in item:
            return item["_submit"]
    return None


def _set_meta_submit(auth: AuthorizationRequest, meta: dict) -> None:
    factors = [f for f in (auth.top_factors or []) if not (isinstance(f, dict) and "_submit" in f)]
    factors.append({"_submit": meta})
    auth.top_factors = factors


def submit_authorization(command: SubmitCommand) -> SubmitResult:
    if not command.idempotency_key.strip():
        raise ValueError("Idempotency-Key required")

    with transaction.atomic():
        order = ServiceOrder.objects.select_for_update().filter(
            tenant_id=command.tenant_id, id=command.order_id
        ).first()
        if order is None:
            raise LookupError("ServiceOrder not found")
        auth = order.auth_request
        if auth is None:
            raise LookupError("No AuthorizationRequest — assess + HITL first")

        assert_may_submit(
            review_status=auth.review_status,
            submission_status=auth.submission_status,
        )

        prior = _meta_submit(auth)
        if prior and prior.get("idempotencyKey") == command.idempotency_key:
            return SubmitResult(
                authorization_request_id=auth.id,
                submission_status=auth.submission_status,
                claim_fhir_id=prior.get("claimFhirId"),
                rail_ref=prior.get("railRef"),
                scrub_blocked=False,
                duplicate=True,
                error=None,
            )

        snapshot = freeze_order(
            tenant_id=command.tenant_id, order_id=command.order_id
        )
        report = brvr_preflight(snapshot)
        if not report.ok:
            emit(
                "preauth.submit_blocked",
                tenant_id=command.tenant_id,
                correlation_id=command.correlation_id,
                payload={
                    "orderId": str(command.order_id),
                    "issues": [i.code for i in report.issues if i.blocking],
                },
            )
            return SubmitResult(
                authorization_request_id=auth.id,
                submission_status=auth.submission_status,
                claim_fhir_id=None,
                rail_ref=None,
                scrub_blocked=True,
                duplicate=False,
                error="SCRUB_BLOCKED",
            )

        # --- PA-6: canonical Claim use=preauthorization ---
        patient = Patient.objects.filter(
            tenant_id=command.tenant_id, id=snapshot.patient_id
        ).first()
        if patient is None or not patient.fhir_patient_id:
            raise ValueError("Patient missing fhir_patient_id — create via Group D first")

        from apps.canonical.claim_clinical import create_claim
        from apps.canonical.errors import CanonicalValidationError

        diagnoses = [
            {"type": "Principal" if i == 0 else "Secondary", "code": code}
            for i, code in enumerate(snapshot.diagnoses or ("Z00.00",))
        ]
        items = [
            {
                "code": snapshot.service_code,
                "quantity": (snapshot.facts or {}).get("quantity") or 1,
                "net_amount": "0.00",
                "clinician_licence": snapshot.clinician_id,
            }
        ]
        try:
            stored = create_claim(
                tenant_id=command.tenant_id,
                actor=command.actor,
                use="preauthorization",
                patient_fhir_id=patient.fhir_patient_id.replace("Patient/", ""),
                encounter_fhir_id=None,
                facility_id=snapshot.facility_id,
                diagnoses=diagnoses,
                items=items,
                insurer_payer_code=snapshot.payer_code,
                authorization_request_id=str(auth.id),
            )
        except CanonicalValidationError as exc:
            return SubmitResult(
                authorization_request_id=auth.id,
                submission_status=auth.submission_status,
                claim_fhir_id=None,
                rail_ref=None,
                scrub_blocked=True,
                duplicate=False,
                error=f"FHIR_VALIDATION:{exc}",
            )

        claim_fhir_id = f"Claim/{stored.get('id')}"

        rail = submit_prior_request(
            snapshot=snapshot,
            idempotency_key=command.idempotency_key,
            disposition=command.disposition,
        )
        if not rail.ok:
            return SubmitResult(
                authorization_request_id=auth.id,
                submission_status=auth.submission_status,
                claim_fhir_id=claim_fhir_id,
                rail_ref=None,
                scrub_blocked=rail.error is not None
                and str(rail.error).startswith("SCRUB_BLOCKED"),
                duplicate=False,
                error=rail.error,
            )

        auth.submission_status = SubmissionStatus.SUBMITTED
        _set_meta_submit(
            auth,
            {
                "idempotencyKey": command.idempotency_key,
                "claimFhirId": claim_fhir_id,
                "railRef": rail.rail_ref,
                "submittedAt": timezone.now().isoformat(),
                "xmlSha": str(hash(rail.xml)),
            },
        )
        auth.updated_by = command.actor
        auth.save(
            update_fields=[
                "submission_status",
                "top_factors",
                "updated_by",
                "updated_at",
            ]
        )

    emit(
        "preauth.submitted",
        tenant_id=command.tenant_id,
        correlation_id=command.correlation_id,
        payload={
            "orderId": str(command.order_id),
            "authorizationRequestId": str(auth.id),
            "claimFhirId": claim_fhir_id,
            "railRef": rail.rail_ref,
            "duplicate": rail.duplicate,
        },
    )

    return SubmitResult(
        authorization_request_id=auth.id,
        submission_status=auth.submission_status,
        claim_fhir_id=claim_fhir_id,
        rail_ref=rail.rail_ref,
        scrub_blocked=False,
        duplicate=rail.duplicate,
        error=None,
    )

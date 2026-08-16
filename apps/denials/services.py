"""Denial recovery against LLD §3.3.9 denial_case / appeal (no DenialHandoff)."""
from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.common.enums import AppealAuthor, AppealStatus, DenialCategory, PaymentStatus
from apps.denials.models import Appeal, Denial, DenialCase
from apps.reconciliation.models import Variance


def _patient_name(case) -> str:
    if case is None or not case.patient_id:
        return ""
    p = case.patient
    try:
        return p.get_full_name() or ""
    except Exception:
        return getattr(p, "mrn", "") or ""


def _category_for_code(code: str) -> str:
    u = (code or "").upper()
    if u.startswith("AUTH"):
        return DenialCategory.AUTHORIZATION
    if u.startswith("MNEC"):
        return DenialCategory.MEDICAL_NECESSITY
    if u.startswith("PRCE") or u.startswith("BENX"):
        return DenialCategory.BENEFIT_LIMIT
    return DenialCategory.CODING


@transaction.atomic
def create_denial_from_variance(
    variance: Variance,
    *,
    actor=None,
) -> DenialCase:
    """Materialize DenialCase + draft Appeal from a recon variance (replaces handoff)."""
    recon = variance.reconciliation
    if recon is None:
        raise ValueError("Variance has no reconciliation")

    existing = None
    if variance.appeal_id:
        existing = DenialCase.objects.filter(appeals__id=variance.appeal_id).first()
    if existing is not None:
        return existing

    denial_code = variance.denial_code_id or "PRCE-002"
    denial = DenialCase.objects.create(
        tenant=variance.tenant,
        case=recon.case,
        claim_id=recon.claim_id,
        payer=recon.payer,
        denial_code_id=denial_code,
        category=_category_for_code(denial_code),
        amount_aed=variance.amount_aed,
        deadline_at=timezone.now() + timedelta(days=14),
        winnability=Decimal("55.00"),
        status=AppealStatus.PENDING,
    )
    appeal = Appeal.objects.create(
        tenant=variance.tenant,
        denial_case=denial,
        status=AppealStatus.DRAFT,
        drafted_by=AppealAuthor.AGENT,
        evidence=[],
        urgency_score=Decimal("70.00"),
        value_score=Decimal("50.00"),
        winnability_score=Decimal("55.00"),
        priority_score=Decimal("60.00"),
    )
    variance.routed_to_appeal = True
    variance.appeal_id = appeal.id
    variance.save(update_fields=["routed_to_appeal", "appeal_id", "updated_at"])
    return denial


# Back-compat name used by older callers.
def create_denial_from_handoff(*args, **kwargs):
    raise RuntimeError(
        "DenialHandoff removed — use create_denial_from_variance(Variance) or flag_variance()"
    )


def denial_fe_payload(denial: DenialCase) -> dict:
    appeal = denial.appeals.order_by("created_at").first()
    patient = _patient_name(denial.case)
    return {
        "id": str(appeal.id) if appeal else str(denial.id),
        "denial_id": str(denial.id),
        "denial_number": f"APL-{str(denial.id)[:8]}",
        "claimId": denial.claim_id,
        "patientName": patient or "—",
        "payer": denial.payer.name if denial.payer_id else "—",
        "amountAed": float(denial.amount_aed),
        # FE toDenialCase reads camelCase denialCode (string), not the FK object.
        "denialCode": denial.denial_code_id or "—",
        "denialReason": denial.category,
        "status": denial.status,
        "filedAt": denial.created_at.isoformat() if denial.created_at else timezone.now().isoformat(),
    }


@transaction.atomic
def resolve_denial(denial: DenialCase, *, outcome: str, actor=None) -> dict:
    """Mark denial/appeal Won|Lost and close linked variance."""
    if outcome not in ("won", "lost"):
        raise ValueError(f"Invalid outcome={outcome!r}")
    if denial.status in {AppealStatus.WON, AppealStatus.LOST}:
        raise ValueError(f"Denial already terminal status={denial.status}")

    appeal = denial.appeals.order_by("created_at").first()
    if appeal is None:
        appeal = Appeal.objects.create(
            tenant=denial.tenant,
            denial_case=denial,
            status=AppealStatus.DRAFT,
            drafted_by=AppealAuthor.HUMAN,
            evidence=[],
        )

    if outcome == "won":
        denial.status = AppealStatus.WON
        appeal.status = AppealStatus.WON
        appeal.recovered_aed = denial.amount_aed
    else:
        denial.status = AppealStatus.LOST
        appeal.status = AppealStatus.LOST
    appeal.outcome_at = timezone.now()
    appeal.submitted_at = appeal.submitted_at or timezone.now()
    appeal.save()
    denial.save(update_fields=["status", "updated_at"])

    variance = Variance.objects.filter(appeal_id=appeal.id).select_related(
        "reconciliation__case"
    ).first()
    recon = None
    remittance = None
    if variance is not None:
        from apps.reconciliation.services import resolve_variance

        recon_row = variance.reconciliation
        remittance = recon_row.case.claim_submissions.first() if False else None
        # Resolve via remittance linked through claim_submission on recon case.
        from apps.reconciliation.models import Remittance

        remittance = (
            Remittance.objects.filter(
                tenant_id=denial.tenant_id,
                claim_submission__claim_id=denial.claim_id,
            )
            .order_by("-received_at")
            .first()
        )
        if remittance is not None:
            recon = resolve_variance(
                remittance,
                outcome="recovered" if outcome == "won" else "written_off",
                reviewer=actor,
                resolved_amount=denial.amount_aed if outcome == "won" else None,
            )
        else:
            if denial.case_id:
                denial.case.payment_status = (
                    PaymentStatus.PAID if outcome == "won" else PaymentStatus.RECONCILED
                )
                denial.case.save(update_fields=["payment_status", "updated_at"])

    return {
        "denial_id": str(denial.id),
        "denial_status": denial.status,
        "appeal_status": appeal.status,
        "claim_status": denial.case.status if denial.case_id else None,
        "remittance_status": None,
        "remittance_id": str(remittance.id) if remittance else None,
        "variance_case_status": recon.status if recon else None,
        "fe_case": denial_fe_payload(denial),
    }

"""Denial recovery: create Denial (+ draft Appeal) from recon DenialHandoff."""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.claims.models import InboxItem
from apps.denials.models import Appeal, Denial
from apps.reconciliation.models import DenialHandoff


def _handoff_id_from_denial_number(denial_number: str) -> int | None:
    if not denial_number.startswith("APL-RECON-"):
        return None
    try:
        return int(denial_number.rsplit("-", 1)[-1])
    except ValueError:
        return None


def _patient_name(claim) -> str:
    if not claim.patient_id:
        return ""
    p = claim.patient
    return (getattr(p, "full_name", None) or f"{p.first_name} {p.last_name}").strip()


@transaction.atomic
def create_denial_from_handoff(
    handoff: DenialHandoff,
    *,
    actor=None,
) -> Denial:
    """
    Materialize apps.denials.Denial (+ draft Appeal) from a recon handoff.
    Idempotent on handoff id via denial_number APL-RECON-{handoff.id}.
    """
    claim = handoff.claim
    if claim is None:
        raise ValueError("Handoff has no claim")

    denial_number = f"APL-RECON-{handoff.id}"
    existing = Denial.objects.filter(denial_number=denial_number).first()
    if existing is not None:
        if existing.status == Denial.Status.OPEN:
            existing.status = Denial.Status.IN_APPEAL
            existing.save(update_fields=["status", "updated_at"])
        return existing

    payload = handoff.payload or {}
    lines = payload.get("lines") or []
    denial_code = ""
    for ln in lines:
        code = (ln.get("denial_code") or "").strip()
        if code:
            denial_code = code
            break

    variance_reason = (payload.get("variance_reason") or "").strip()
    reviewer_note = (payload.get("reviewer_note") or "").strip()
    amount = Decimal("0")
    for ln in lines:
        try:
            amount += Decimal(str(ln.get("variance") or 0))
        except Exception:
            pass
    if amount <= 0 and handoff.reconciliation_review_id:
        rem = handoff.reconciliation_review.remittance
        if rem is not None:
            amount = rem.variance_amount or Decimal("0")

    reason_parts = [p for p in (variance_reason, reviewer_note) if p]
    denial_reason = " | ".join(reason_parts) or "Routed from reconciliation"

    payer = claim.payer
    if payer is None:
        raise ValueError("Claim has no payer for denial routing")

    denial = Denial.objects.create(
        organization=claim.organization,
        claim=claim,
        payer=payer,
        denial_number=denial_number,
        denial_code=denial_code,
        denial_reason=denial_reason[:2000],
        amount=amount,
        currency="AED",
        status=Denial.Status.IN_APPEAL,
        assigned_to=actor if getattr(actor, "pk", None) else None,
        urgency_score=0.7,
        value_score=0.5,
        winnability_score=0.55,
        priority_score=0.6,
        dhic_deadline_at=timezone.now() + timedelta(days=14),
    )

    appeal_number = f"{denial_number}-A1"
    Appeal.objects.get_or_create(
        appeal_number=appeal_number,
        defaults={
            "denial": denial,
            "status": Appeal.Status.DRAFT,
            "draft_letter": "",
        },
    )

    InboxItem.objects.update_or_create(
        claim=claim,
        item_type=InboxItem.ItemType.DENIAL,
        status=InboxItem.Status.OPEN,
        defaults={
            "organization_id": claim.organization_id,
            "payer_id": payer.id,
            "denial": denial,
            "title": f"{_patient_name(claim) or claim.claim_number} · {denial_number}",
            "subtitle": f"{payer.name} · {denial_code or '—'} · AED {amount}",
            "agent_recommendation": variance_reason or "denial_handoff",
            "priority": InboxItem.Priority.HIGH,
            "tab_key": "denials",
            "sla_due_at": claim.sla_due_at,
        },
    )

    payload = dict(payload)
    payload["denial_id"] = denial.id
    payload["denial_number"] = denial.denial_number
    payload["appeal_number"] = appeal_number
    payload["claim_number"] = claim.claim_number
    payload["patient_name"] = _patient_name(claim)
    payload["payer_name"] = payer.name
    payload["amount_aed"] = str(amount)
    handoff.payload = payload
    handoff.status = DenialHandoff.Status.CONSUMED
    handoff.save(update_fields=["payload", "status", "updated_at"])

    return denial


def denial_fe_payload(denial: Denial) -> dict:
    """Shape aligned with FE DenialCase for case-store upsert."""
    appeal = denial.appeals.order_by("id").first()
    patient = ""
    if denial.claim_id and denial.claim.patient_id:
        patient = _patient_name(denial.claim)
    fe_status = "Draft"
    if denial.status == Denial.Status.WON:
        fe_status = "Won"
    elif denial.status == Denial.Status.LOST:
        fe_status = "Lost"
    elif denial.status == Denial.Status.IN_APPEAL:
        appeal_st = appeal.status if appeal else ""
        if appeal_st == Appeal.Status.SUBMITTED:
            fe_status = "Submitted"
        elif appeal_st == Appeal.Status.DRAFT:
            fe_status = "Draft"
        else:
            fe_status = "Pending"
    return {
        "id": appeal.appeal_number if appeal else denial.denial_number,
        "denial_id": denial.id,
        "denial_number": denial.denial_number,
        "claimId": denial.claim.claim_number,
        "patientName": patient or "—",
        "payer": denial.payer.name if denial.payer_id else "—",
        "amountAed": float(denial.amount),
        "denialCode": denial.denial_code or "—",
        "denialReason": denial.denial_reason or "",
        "status": fe_status,
        "filedAt": denial.created_at.isoformat() if denial.created_at else timezone.now().isoformat(),
    }


@transaction.atomic
def resolve_denial(denial: Denial, *, outcome: str, actor=None) -> dict:
    """
    Mark denial/appeal won|lost and close the linked recon variance case.
    won → resolve_variance recovered; lost → written_off.
    """
    if outcome not in ("won", "lost"):
        raise ValueError(f"Invalid outcome={outcome!r}")
    if denial.status in {Denial.Status.WON, Denial.Status.LOST, Denial.Status.WRITTEN_OFF}:
        raise ValueError(f"Denial already terminal status={denial.status}")

    appeal = denial.appeals.order_by("id").first()
    if appeal is None:
        appeal = Appeal.objects.create(
            denial=denial,
            appeal_number=f"{denial.denial_number}-A1",
            status=Appeal.Status.DRAFT,
        )

    if outcome == "won":
        denial.status = Denial.Status.WON
        appeal.status = Appeal.Status.WON
        appeal.recovered_amount = denial.amount
    else:
        denial.status = Denial.Status.LOST
        appeal.status = Appeal.Status.LOST
    appeal.submitted_at = appeal.submitted_at or timezone.now()
    appeal.save()
    denial.save(update_fields=["status", "updated_at"])

    InboxItem.objects.filter(
        denial=denial, status=InboxItem.Status.OPEN
    ).update(status=InboxItem.Status.DONE, updated_at=timezone.now())

    # Sync recon variance for the remittance that produced this denial.
    from apps.reconciliation.models import ReconciliationReview, Remittance
    from apps.reconciliation.services import resolve_variance

    remittance = None
    handoff = None
    hid = _handoff_id_from_denial_number(denial.denial_number)
    if hid is not None:
        handoff = (
            DenialHandoff.objects.select_related("reconciliation_review__remittance")
            .filter(pk=hid)
            .first()
        )
    if handoff is None:
        handoff = (
            DenialHandoff.objects.filter(claim_id=denial.claim_id)
            .filter(payload__denial_id=denial.id)
            .select_related("reconciliation_review__remittance")
            .order_by("-id")
            .first()
        )
    if handoff and handoff.reconciliation_review_id:
        remittance = handoff.reconciliation_review.remittance
    if remittance is None:
        remittance = (
            Remittance.objects.filter(claim_id=denial.claim_id)
            .filter(
                reviews__case_status=ReconciliationReview.CaseStatus.INVESTIGATING
            )
            .order_by("-id")
            .distinct()
            .first()
        )

    recon = None
    if remittance is not None:
        investigating = remittance.reviews.filter(
            case_status=ReconciliationReview.CaseStatus.INVESTIGATING
        ).exists()
        if investigating:
            if outcome == "won":
                recon = resolve_variance(
                    remittance,
                    outcome="recovered",
                    reviewer=actor,
                    resolved_amount=remittance.variance_amount,
                )
            else:
                recon = resolve_variance(
                    remittance,
                    outcome="written_off",
                    reviewer=actor,
                )

    claim = denial.claim
    claim.refresh_from_db()
    if remittance is not None:
        remittance.refresh_from_db()

    return {
        "denial_id": denial.id,
        "denial_status": denial.status,
        "appeal_status": appeal.status,
        "claim_status": claim.status,
        "remittance_status": remittance.status if remittance else None,
        "remittance_id": remittance.id if remittance else None,
        "variance_case_status": recon.case_status if recon else None,
        "fe_case": denial_fe_payload(denial),
    }

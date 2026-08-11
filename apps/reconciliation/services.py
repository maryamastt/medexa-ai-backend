"""
Reconciliation agent against LLD §3.3.8 tables:
remittance → remit_line → reconciliation → variance (± appeal route).
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.agents.models import AgentDecision
from apps.audit.services import log_event
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Case, Claim, Payer, ServiceLine
from apps.common.enums import (
    AgentKind,
    AppealStatus,
    DenialCategory,
    PaymentStatus,
    RemitLineStatus,
    ReconStatus,
)
from apps.denials.models import Appeal, DenialCase
from apps.reconciliation.models import RemitLine, Remittance, Reconciliation, Variance


def _dec(value) -> Decimal:
    if value is None or value == "":
        return Decimal("0")
    return Decimal(str(value))


def _line_status(net: Decimal, paid: Decimal) -> str:
    if paid == net:
        return RemitLineStatus.MATCHED
    if paid == 0 and net > 0:
        return RemitLineStatus.SHORT_PAID
    if 0 < paid < net:
        return RemitLineStatus.UNDERPAID
    return RemitLineStatus.UNMATCHED


def _worst_status(statuses: list[str]) -> str:
    order = [
        RemitLineStatus.UNMATCHED,
        RemitLineStatus.SHORT_PAID,
        RemitLineStatus.UNDERPAID,
        RemitLineStatus.MATCHED,
    ]
    for s in order:
        if s in statuses:
            return s
    return ReconStatus.UNMATCHED


@transaction.atomic
def ingest_remittance(payload: dict[str, Any], *, tenant=None, organization=None) -> Remittance:
    """Create Remittance + RemitLines from ERA JSON; upsert Reconciliation rollup."""
    tenant = tenant or organization
    if tenant is None:
        raise ValueError("tenant required")

    payment_reference = (payload.get("payment_reference") or payload.get("remittance_number") or "").strip()
    if not payment_reference:
        raise ValueError("payment_reference is required")

    claim_ref = (payload.get("claim_ref") or payload.get("claim_id") or "").strip()
    submission = None
    case = None
    if claim_ref:
        submission = ClaimSubmission.objects.filter(tenant=tenant, claim_id=claim_ref).first()
        if submission is None:
            case = Case.objects.filter(tenant=tenant, case_ref=claim_ref).first()
            if case is not None:
                submission = ClaimSubmission.objects.filter(tenant=tenant, case=case).order_by("-created_at").first()
        else:
            case = submission.case

    if submission is None:
        raise ValueError(f"No claim_submission for claim_ref={claim_ref!r}")

    settlement = payload.get("date_settlement") or payload.get("paid_at")
    if isinstance(settlement, str) and settlement:
        settlement = date.fromisoformat(settlement[:10])
    if settlement is None:
        settlement = timezone.now().date()

    remittance, _ = Remittance.objects.update_or_create(
        tenant=tenant,
        payment_reference=payment_reference,
        defaults={
            "claim_submission": submission,
            "id_payer": payload.get("id_payer") or "",
            "date_settlement": settlement,
            "xml_s3_key": payload.get("xml_s3_key") or f"era/{payment_reference}.xml",
            "received_at": timezone.now(),
        },
    )
    remittance.lines.all().delete()

    billed_total = Decimal("0")
    paid_total = Decimal("0")
    statuses: list[str] = []
    for i, row in enumerate(payload.get("lines") or [], start=1):
        net = _dec(row.get("net_aed") or row.get("billed_amount"))
        paid = _dec(row.get("payment_amount_aed") or row.get("paid_amount"))
        st = _line_status(net, paid)
        statuses.append(st)
        billed_total += net
        paid_total += paid
        RemitLine.objects.create(
            tenant=tenant,
            remittance=remittance,
            activity_id=str(row.get("activity_id") or row.get("line_number") or i),
            code=(row.get("code") or row.get("cpt_code") or "").strip() or "UNKNOWN",
            net_aed=net,
            payment_amount_aed=paid,
            denial_code=(row.get("denial_code") or None) or None,
            status=st,
        )

    payer = submission.payer
    claim_id = submission.claim_id
    if case is None:
        case = submission.case

    recon, _ = Reconciliation.objects.update_or_create(
        tenant=tenant,
        claim_id=claim_id,
        defaults={
            "case": case,
            "payer": payer,
            "billed_aed": billed_total,
            "paid_aed": paid_total,
            "variance_aed": billed_total - paid_total,
            "status": _worst_status(statuses),
        },
    )
    # Attach for callers that expect remittance.reconciliation
    remittance._reconciliation = recon  # type: ignore[attr-defined]
    return remittance


def _reconciliation_for(remittance: Remittance) -> Reconciliation:
    recon = getattr(remittance, "_reconciliation", None)
    if recon is not None:
        return recon
    return (
        Reconciliation.objects.filter(
            tenant_id=remittance.tenant_id,
            claim_id=remittance.claim_submission.claim_id,
        )
        .order_by("-created_at")
        .first()
    )


@transaction.atomic
def run_reconciliation(remittance: Remittance, *, actor=None, mode=None) -> dict:
    """Deterministic roll-up + agent_decision row. Optional Groq path omitted (schema cutover)."""
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")

    lines = list(remittance.lines.all())
    statuses = [ln.status for ln in lines]
    recon.status = _worst_status(statuses)
    recon.billed_aed = sum((ln.net_aed for ln in lines), Decimal("0"))
    recon.paid_aed = sum((ln.payment_amount_aed for ln in lines), Decimal("0"))
    recon.variance_aed = recon.billed_aed - recon.paid_aed
    recon.save(update_fields=["status", "billed_aed", "paid_aed", "variance_aed", "updated_at"])

    if recon.status == ReconStatus.MATCHED:
        decision = "Matched"
        action = "Post payment"
    elif recon.status in (ReconStatus.UNDERPAID, ReconStatus.SHORT_PAID):
        decision = recon.status
        action = "Flag variance / route to denials"
    else:
        decision = "Unmatched"
        action = "Investigate unmatched lines"

    AgentDecision.objects.create(
        tenant=remittance.tenant,
        case=recon.case,
        agent=AgentKind.RECONCILIATION,
        decision=decision,
        explanation=f"billed={recon.billed_aed} paid={recon.paid_aed} variance={recon.variance_aed}",
        rule_cited=None,
        readiness_score=None,
        inputs_ref={"remittance_id": str(remittance.id), "payment_reference": remittance.payment_reference},
    )

    try:
        log_event(
            tenant=remittance.tenant,
            case=recon.case,
            actor=getattr(actor, "email", None) or "agent:reconciliation",
            action="Agent Decision",
            detail=f"Recon {recon.claim_id}: {decision}",
        )
    except Exception:
        pass

    return {
        "remittance_id": remittance.id,
        "reconciliation_id": recon.id,
        "status": recon.status,
        "decision": decision,
        "recommended_action": action,
        "billed_aed": str(recon.billed_aed),
        "paid_aed": str(recon.paid_aed),
        "variance_aed": str(recon.variance_aed),
    }


@transaction.atomic
def post_payment(remittance: Remittance, *, reviewer=None, note: str = "") -> Reconciliation:
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")
    if recon.posted_at:
        return recon
    recon.posted_at = timezone.now()
    if recon.status == ReconStatus.MATCHED:
        recon.case.payment_status = PaymentStatus.PAID
        recon.case.save(update_fields=["payment_status", "updated_at"])
    recon.save(update_fields=["posted_at", "updated_at"])
    try:
        log_event(
            tenant=remittance.tenant,
            case=recon.case,
            actor=getattr(reviewer, "email", None) or "system",
            action="Payment Posted",
            detail=note or f"Posted {recon.claim_id}",
        )
    except Exception:
        pass
    return recon


@transaction.atomic
def flag_variance(
    remittance: Remittance,
    *,
    variance_reason: str,
    reasoning: str = "",
    owner_name: str = "",
    due_date=None,
    reviewer=None,
) -> Variance:
    """Open variance rows and route shortfalls to denial_case + appeal."""
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")

    short_lines = [
        ln
        for ln in remittance.lines.all()
        if ln.status in (RemitLineStatus.UNDERPAID, RemitLineStatus.SHORT_PAID)
    ]
    if not short_lines:
        raise ValueError("No shortfall lines to flag")

    # One open variance per remittance rollup (idempotent).
    existing = Variance.objects.filter(
        reconciliation=recon, routed_to_appeal=True
    ).first()
    if existing is not None:
        return existing

    first = short_lines[0]
    amount = sum((ln.net_aed - ln.payment_amount_aed for ln in short_lines), Decimal("0"))
    denial_code = first.denial_code_id or "PRCE-002"

    variance = Variance.objects.create(
        tenant=remittance.tenant,
        reconciliation=recon,
        remit_line=first,
        amount_aed=amount,
        denial_code_id=denial_code,
        reason=variance_reason or reasoning or "Underpayment",
        routed_to_appeal=False,
    )

    # Route to denials (replaces DenialHandoff).
    category = DenialCategory.CODING
    code_u = (denial_code or "").upper()
    if code_u.startswith("AUTH"):
        category = DenialCategory.AUTHORIZATION
    elif code_u.startswith("MNEC"):
        category = DenialCategory.MEDICAL_NECESSITY
    elif code_u.startswith("PRCE") or code_u.startswith("BENX"):
        category = DenialCategory.BENEFIT_LIMIT

    denial = DenialCase.objects.create(
        tenant=remittance.tenant,
        case=recon.case,
        claim_id=recon.claim_id,
        payer=recon.payer,
        denial_code_id=denial_code,
        category=category,
        amount_aed=amount,
        deadline_at=timezone.now() + timedelta(days=14),
        winnability=Decimal("55.00"),
        status=AppealStatus.PENDING,
    )
    appeal = Appeal.objects.create(
        tenant=remittance.tenant,
        denial_case=denial,
        status=AppealStatus.DRAFT,
        drafted_by="agent",
        evidence=[],
        urgency_score=Decimal("70.00"),
        value_score=Decimal("50.00"),
        winnability_score=Decimal("55.00"),
        priority_score=Decimal("60.00"),
    )
    variance.routed_to_appeal = True
    variance.appeal_id = appeal.id
    variance.save(update_fields=["routed_to_appeal", "appeal_id", "updated_at"])

    recon.case.payment_status = PaymentStatus.PARTIALLY_PAID
    recon.case.save(update_fields=["payment_status", "updated_at"])

    try:
        log_event(
            tenant=remittance.tenant,
            case=recon.case,
            actor=getattr(reviewer, "email", None) or "system",
            action="Variance Flagged",
            detail=f"{variance_reason}: {amount}",
        )
    except Exception:
        pass
    return variance


@transaction.atomic
def resolve_variance(
    remittance: Remittance,
    *,
    outcome: str,
    reviewer=None,
    resolved_amount=None,
) -> Variance:
    """Close variances on a remittance's reconciliation (recovered | written_off)."""
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")
    variance = (
        Variance.objects.filter(reconciliation=recon).order_by("-created_at").first()
    )
    if variance is None:
        raise ValueError("No variance to resolve")

    if outcome == "recovered":
        variance.reason = (variance.reason or "") + " | recovered"
        recon.case.payment_status = PaymentStatus.PAID
    else:
        variance.reason = (variance.reason or "") + " | written_off"
        recon.case.payment_status = PaymentStatus.RECONCILED
    variance.save(update_fields=["reason", "updated_at"])
    recon.case.save(update_fields=["payment_status", "updated_at"])
    if not recon.posted_at:
        recon.posted_at = timezone.now()
        recon.save(update_fields=["posted_at", "updated_at"])

    try:
        log_event(
            tenant=remittance.tenant,
            case=recon.case,
            actor=getattr(reviewer, "email", None) or "system",
            action="Variance Resolved",
            detail=outcome,
        )
    except Exception:
        pass
    # Attach case_status-like attr for old callers.
    variance.case_status = "recovered" if outcome == "recovered" else "written_off"  # type: ignore[attr-defined]
    return variance


@transaction.atomic
def review_agent_decision(
    remittance: Remittance,
    *,
    decision: str,
    reviewer,
    override_reason: str = "",
    **kwargs,
) -> dict:
    """Accept/reject agent recon decision (HumanReview table removed — audit only)."""
    recon = _reconciliation_for(remittance)
    try:
        log_event(
            tenant=remittance.tenant,
            case=recon.case if recon else None,
            actor=getattr(reviewer, "email", None) or "system",
            action="Approve" if decision in ("accept", "accepted") else "Override",
            detail=override_reason or decision,
        )
    except Exception:
        pass
    return {"status": decision, "remittance_id": remittance.id}


# Stubs kept so older imports don't explode mid-cutover.
def match_remittance(remittance: Remittance) -> Remittance:
    return remittance


def compare_lines(remittance: Remittance) -> list:
    return list(remittance.lines.all())


def infer_line_reasons(remittance: Remittance) -> list:
    return list(remittance.lines.all())

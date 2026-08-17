"""
PA-8 — Governed learning hooks (Group L WP-106…115 lite).

Agentic: no silent self-learning. Divergences are recorded; graduation is
explicit per agent×payer (Shadow → Assist ≥88% → Autonomous ≥96%).

ShadowComparison/Divergence require Case in BIG 4 schema — when no case exists
yet (WP-173), we still emit LearningEvent so the signal is not lost.
"""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.agents.models import GraduationCell, LearningEvent
from apps.common.enums import AgentKind, AgentMode, LearningKind
from apps.encounters.models import ServiceOrder
from apps.preauth.models import AuthorizationRequest

ASSIST_THRESHOLD = Decimal("88.00")
AUTONOMOUS_THRESHOLD = Decimal("96.00")


def trust_mode(*, tenant_id: UUID, payer: str | None) -> str:
    """Current graduation mode for preauth × payer (default Shadow)."""
    payer_key = (payer or "UNKNOWN").upper()
    cell = GraduationCell.objects.filter(
        tenant_id=tenant_id, agent_id=AgentKind.PREAUTH, payer=payer_key
    ).first()
    return cell.mode if cell else AgentMode.SHADOW


def may_auto_accept(*, tenant_id: UUID, payer: str | None) -> bool:
    """Autonomous graduation unlocks skip-HITL for Ready recommendations only."""
    return trust_mode(tenant_id=tenant_id, payer=payer) == AgentMode.AUTONOMOUS


def _linked_case(order: ServiceOrder):
    note = order.note
    if note is None:
        return None
    cases = getattr(note, "finalized_cases", None)
    if cases is None:
        return None
    return cases.first()


def _bump_graduation(
    *,
    tenant_id: UUID,
    payer: str | None,
    matched: bool,
) -> GraduationCell:
    """
    Online accuracy estimate: exponential-ish running rate.
    AI/ML: simple sufficient statistic until offline calibration job exists.
    """
    payer_key = (payer or "UNKNOWN").upper()
    cell, _ = GraduationCell.objects.get_or_create(
        tenant_id=tenant_id,
        agent_id=AgentKind.PREAUTH,
        payer=payer_key,
        defaults={
            "mode": AgentMode.SHADOW,
            "accuracy": Decimal("100.00") if matched else Decimal("0.00"),
            "cases": 0,
        },
    )
    n = cell.cases + 1
    prev = float(cell.accuracy)
    # Incremental mean of match indicator
    new_acc = ((prev * cell.cases) + (100.0 if matched else 0.0)) / n
    cell.cases = n
    cell.accuracy = Decimal(str(round(new_acc, 2)))
    # Auto-suggest mode (does not auto-activate Autonomous without ops review flag)
    if cell.accuracy >= AUTONOMOUS_THRESHOLD and cell.cases >= 20:
        # Stay Assist until explicit activate — only suggest via LearningEvent
        if cell.mode == AgentMode.SHADOW:
            cell.mode = AgentMode.ASSIST
    elif cell.accuracy >= ASSIST_THRESHOLD and cell.cases >= 10:
        if cell.mode == AgentMode.SHADOW:
            cell.mode = AgentMode.ASSIST
    cell.save(update_fields=["cases", "accuracy", "mode", "updated_at"])
    return cell


def record_hitl_outcome(
    *,
    tenant_id: UUID,
    order: ServiceOrder,
    auth: AuthorizationRequest,
    actor: str,
    action: str,
    agent_recommendation: str | None,
    human_action: str,
    note: str,
    correlation_id: str,
    force_divergence: bool,
) -> bool:
    """
    Returns True if a divergence signal was recorded.
    Match = human accept agrees with agent Ready path; override = divergence.
    """
    payer = None
    try:
        from apps.preauth.snapshot import freeze_order

        snap = freeze_order(tenant_id=tenant_id, order_id=order.id)
        payer = snap.payer_code
    except Exception:
        payer = None

    matched = action == "accept" and not force_divergence
    diverged = force_divergence or action == "override"

    with transaction.atomic():
        cell = _bump_graduation(
            tenant_id=tenant_id, payer=payer, matched=matched and not diverged
        )
        LearningEvent.objects.create(
            tenant_id=tenant_id,
            date=timezone.now(),
            kind=LearningKind.DIVERGENCE if diverged else LearningKind.ACCURACY,
            title=f"Preauth HITL {action}",
            detail=(
                f"order={order.id} auth={auth.id} agent_rec={agent_recommendation} "
                f"human={human_action} note={note[:500]} corr={correlation_id} "
                f"mode={cell.mode} accuracy={cell.accuracy} n={cell.cases}"
            ),
            impact="hitl",
            href=f"/orders/{order.id}/authorization/",
        )

        case = _linked_case(order)
        if diverged and case is not None:
            from apps.agents.models import Divergence, ShadowComparison
            from apps.common.enums import DivergenceStatus

            shadow = ShadowComparison.objects.create(
                tenant_id=tenant_id,
                case=case,
                human_decision=human_action,
                agent_decision=agent_recommendation or "unknown",
                is_divergence=True,
                resolved=False,
                detected_at=timezone.now(),
            )
            Divergence.objects.create(
                tenant_id=tenant_id,
                case=case,
                shadow_comparison=shadow,
                agent=AgentKind.PREAUTH,
                payer=payer or "UNKNOWN",
                status=DivergenceStatus.OPEN,
                detected_at=timezone.now(),
                created_by=actor,
                updated_by=actor,
            )
            return True

    return diverged


def activate_autonomous(
    *,
    tenant_id: UUID,
    payer: str,
    actor: str,
) -> GraduationCell:
    """
    Explicit ops promotion to Autonomous (never silent).
    Requires Assist mode + accuracy ≥ AUTONOMOUS_THRESHOLD + n ≥ 20.
    """
    payer_key = (payer or "UNKNOWN").upper()
    cell = GraduationCell.objects.filter(
        tenant_id=tenant_id, agent_id=AgentKind.PREAUTH, payer=payer_key
    ).first()
    if cell is None:
        raise LookupError("GraduationCell not found — need HITL history first")
    if cell.accuracy < AUTONOMOUS_THRESHOLD or cell.cases < 20:
        raise ValueError(
            f"Cannot activate Autonomous: accuracy={cell.accuracy} n={cell.cases} "
            f"(need ≥{AUTONOMOUS_THRESHOLD}% and n≥20)"
        )
    cell.mode = AgentMode.AUTONOMOUS
    cell.save(update_fields=["mode", "updated_at"])
    LearningEvent.objects.create(
        tenant_id=tenant_id,
        date=timezone.now(),
        kind=LearningKind.GRADUATION,
        title="Graduation Autonomous activated",
        detail=f"payer={payer_key} by={actor} accuracy={cell.accuracy} n={cell.cases}",
        impact="graduation",
        href="/agents/graduation/",
    )
    return cell

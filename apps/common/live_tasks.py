"""
live_tasks.py — Celery task definitions for the Live 5-Agent RCM Pipeline.

Every agent in the pipeline (Eligibility, Pre-Auth, Claim Submission,
Reconciliation, Denial/Appeal) fires `run_divergence_learning_task` on
completion so that convergence/divergence signals are uniformly captured
across all agents, driving the GraduationCell trust-graduation loop.

The pipeline itself is kicked off by `run_live_rcm_pipeline_task`, which
updates an AsyncOperation record so the frontend can poll for real-time status.
"""
from __future__ import annotations

import logging

from celery import shared_task
from django.utils import timezone

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Main pipeline task
# ---------------------------------------------------------------------------

@shared_task(bind=True, max_retries=2, default_retry_delay=5)
def run_live_rcm_pipeline_task(
    self,
    *,
    tenant_id: str,
    scenario: str,
    operation_id: str,
):
    """
    Celery task that runs the full 5-agent pipeline and updates the
    AsyncOperation record at every stage so the frontend can poll progress.
    """
    from apps.common.models import AsyncOperation
    from apps.common.live_runner import LiveRCMPipeline

    operation = None
    try:
        operation = AsyncOperation.objects.get(id=operation_id)
        operation.status = AsyncOperation.RUNNING
        operation.save(update_fields=["status"])

        pipeline = LiveRCMPipeline(tenant_id=tenant_id, scenario=scenario)
        result = pipeline.run()

        if result.final_status == "succeeded":
            operation.succeed(result=result.as_dict())
        else:
            failed_step = next(
                (s for s in result.steps if s.status == "failed"), None
            )
            operation.fail(
                code="PIPELINE_ERROR",
                message=failed_step.error if failed_step else "Pipeline failed",
            )
    except Exception as exc:
        logger.exception("[live_tasks] run_live_rcm_pipeline_task failed: %s", exc)
        if operation:
            try:
                operation.fail(code="INTERNAL_ERROR", message=str(exc))
            except Exception:
                pass
        raise self.retry(exc=exc)


# ---------------------------------------------------------------------------
# Per-agent divergence learning task (fired after EVERY agent in every run)
# ---------------------------------------------------------------------------

@shared_task
def run_divergence_learning_task(
    *,
    agent: str,
    tenant_id: str,
    agent_decision: str,
    human_decision: str,
    note: str,
    correlation_id: str,
):
    """
    Records a convergence or divergence event for the given agent into the
    GraduationCell and LearningEvent tables.

    This task is fired after EVERY agent step (Eligibility, Pre-Auth,
    Claim Submission, Reconciliation, Denial/Appeal) — not just Pre-Auth.
    This ensures the trust-graduation loop has signal from the full workflow.
    """
    from apps.agents.models import GraduationCell, LearningEvent
    from apps.common.enums import AgentKind, AgentMode, LearningKind
    from decimal import Decimal

    ASSIST_THRESHOLD = Decimal("88.00")
    AUTONOMOUS_THRESHOLD = Decimal("96.00")

    matched = agent_decision == human_decision
    diverged = not matched

    # Map string agent name to AgentKind enum value
    AGENT_MAP = {
        "ELIGIBILITY": getattr(AgentKind, "ELIGIBILITY", "ELIGIBILITY"),
        "PRE_AUTH": getattr(AgentKind, "PREAUTH", "PREAUTH"),
        "CLAIM_SUBMISSION": getattr(AgentKind, "CLAIM_SUBMISSION", "CLAIM_SUBMISSION"),
        "RECONCILIATION": getattr(AgentKind, "RECONCILIATION", "RECONCILIATION"),
        "DENIAL_APPEAL": getattr(AgentKind, "DENIALS", "DENIALS"),
    }
    agent_kind = AGENT_MAP.get(agent, agent)

    try:
        # Update GraduationCell with running accuracy
        cell, _ = GraduationCell.objects.get_or_create(
            tenant_id=tenant_id,
            agent_id=agent_kind,
            payer="ALL",
            defaults={
                "mode": AgentMode.SHADOW,
                "accuracy": Decimal("100.00") if matched else Decimal("0.00"),
                "cases": 0,
            },
        )
        n = cell.cases + 1
        new_acc = ((float(cell.accuracy) * cell.cases) + (100.0 if matched else 0.0)) / n
        cell.cases = n
        cell.accuracy = Decimal(str(round(new_acc, 2)))
        if cell.accuracy >= AUTONOMOUS_THRESHOLD and cell.cases >= 20:
            if cell.mode == AgentMode.SHADOW:
                cell.mode = AgentMode.ASSIST
        elif cell.accuracy >= ASSIST_THRESHOLD and cell.cases >= 10:
            if cell.mode == AgentMode.SHADOW:
                cell.mode = AgentMode.ASSIST
        cell.save(update_fields=["cases", "accuracy", "mode", "updated_at"])

        # Log learning event
        LearningEvent.objects.create(
            tenant_id=tenant_id,
            date=timezone.now(),
            kind=LearningKind.DIVERGENCE if diverged else LearningKind.ACCURACY,
            title=f"{agent} agent {'divergence' if diverged else 'convergence'}",
            detail=(
                f"agent={agent} agent_decision={agent_decision} "
                f"human_decision={human_decision} note={note[:500]} "
                f"corr={correlation_id} mode={cell.mode} "
                f"accuracy={cell.accuracy} n={cell.cases}"
            ),
            impact="divergence" if diverged else "accuracy",
            href=f"/agents/learning/?agent={agent}",
        )
        logger.info(
            "[divergence_task] agent=%s matched=%s accuracy=%s n=%s mode=%s",
            agent, matched, cell.accuracy, cell.cases, cell.mode,
        )
    except Exception as exc:
        logger.exception("[divergence_task] Failed for agent=%s: %s", agent, exc)

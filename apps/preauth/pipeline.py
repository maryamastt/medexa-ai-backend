"""
Pre-Auth assess orchestrator — Group G WP-61…67 pipeline Phase 1–2.

Agentic control plane (deterministic) + explanation plane (narrative) +
advisory ML plane (scorer). The LLM cannot set requirement or payer_decision.

PA-5/8/9: emit events, SLA clock feature → scorer, Autonomous auto-accept.
"""

from __future__ import annotations

from django.utils import timezone

from apps.common.enums import AuthRequirement, ReviewStatus
from apps.preauth.checklist import missing_documents_for
from apps.preauth.events import emit, sla_status
from apps.preauth.fsm import (
    compose_recommendation,
    initial_review_status,
    initial_submission_status,
    release_state_after_step1,
)
from apps.preauth.learning import may_auto_accept
from apps.preauth.narrative import explain_with_optional_model_log
from apps.preauth.persistence import empty_rules_bundle, persist_assessment
from apps.preauth.scoring import score_assessment
from apps.preauth.snapshot import OrderNotFound, freeze_order
from apps.preauth.step1_discovery import discover_requirement
from apps.preauth.step2_rules import evaluate_for_snapshot
from apps.preauth.types import (
    AssessCommand,
    AssessResult,
    NarrativeResult,
    Recommendation,
)


class PreAuthAssessService:
    """
    Unit of work: snapshot → Step1 → (optional) rules → checklist → score → narrative → persist.

    Short-circuit: NotRequired skips expensive rule evaluation (efficiency) but
    still records an AuthorizationRequest version for audit.
    """

    def assess(self, command: AssessCommand) -> AssessResult:
        started = timezone.now()
        snapshot = freeze_order(tenant_id=command.tenant_id, order_id=command.order_id)
        step1 = discover_requirement(snapshot)

        # PA-9: SLA clock — near_breach feeds WP-67 ΔSLA unless caller overrides.
        sla = sla_status(started_at=started)
        near_sla = command.near_sla_breach or sla.near_breach

        if step1.requirement == AuthRequirement.NOT_REQUIRED:
            rules = empty_rules_bundle(timezone.localdate())
            missing: list[str] = []
        else:
            rules = evaluate_for_snapshot(snapshot)
            missing = missing_documents_for(
                snapshot, required_docs=step1.required_docs
            )

        score = score_assessment(
            snapshot=snapshot,
            step1=step1,
            rules=rules,
            missing_documents=missing,
            near_sla_breach=near_sla,
        )

        if command.include_narrative:
            from django.conf import settings as dj_settings

            narrative = explain_with_optional_model_log(
                tenant_id=command.tenant_id,
                snapshot=snapshot,
                step1=step1,
                rules=rules,
                score=score,
                correlation_id=command.correlation_id,
                use_model=bool(
                    (getattr(dj_settings, "GROQ_API_KEY", None) or "").strip()
                ),
            )
        else:
            narrative = NarrativeResult(
                text="",
                unavailable=True,
                model_invocation_id=None,
            )

        recommendation = compose_recommendation(
            step1=step1, rules=rules, missing_documents=missing
        )
        review = initial_review_status(step1)
        submission = initial_submission_status(step1, recommendation)
        release = release_state_after_step1(step1)

        draft = AssessResult(
            authorization_request_id=None,
            order_id=snapshot.order_id,
            correlation_id=command.correlation_id,
            snapshot=snapshot,
            step1=step1,
            rules=rules,
            missing_documents=tuple(missing),
            score=score,
            narrative=narrative,
            recommendation=recommendation,
            review_status=review,
            submission_status=submission,
            release_state=release,
        )
        result = persist_assessment(result=draft, actor=command.actor)

        # PA-8: Autonomous graduation may auto-accept Ready (never Blocked/Escalate).
        auto_accepted = False
        if (
            result.recommendation == Recommendation.READY
            and result.review_status == ReviewStatus.PENDING
            and may_auto_accept(
                tenant_id=command.tenant_id, payer=snapshot.payer_code
            )
        ):
            from apps.preauth.hitl import HitlCommand, apply_hitl

            hitl = apply_hitl(
                HitlCommand(
                    tenant_id=command.tenant_id,
                    order_id=command.order_id,
                    actor=f"agent:auto:{command.actor}",
                    correlation_id=command.correlation_id,
                    action="accept",
                    note="Autonomous graduation auto-accept",
                )
            )
            auto_accepted = True
            result = AssessResult(
                authorization_request_id=result.authorization_request_id,
                order_id=result.order_id,
                correlation_id=result.correlation_id,
                snapshot=result.snapshot,
                step1=result.step1,
                rules=result.rules,
                missing_documents=result.missing_documents,
                score=result.score,
                narrative=result.narrative,
                recommendation=result.recommendation,
                review_status=hitl.review_status,
                submission_status=hitl.submission_status,
                release_state=result.release_state,
            )

        emit(
            "preauth.assessed",
            tenant_id=command.tenant_id,
            correlation_id=command.correlation_id,
            payload={
                "orderId": str(result.order_id),
                "authorizationRequestId": str(result.authorization_request_id),
                "recommendation": result.recommendation.value,
                "reviewStatus": result.review_status,
                "approvalLikelihood": result.score.approval_likelihood,
                "slaRemainingSeconds": sla.remaining_seconds,
                "slaNearBreach": sla.near_breach,
                "autoAccepted": auto_accepted,
            },
        )
        if result.review_status == ReviewStatus.PENDING:
            emit(
                "preauth.pending_review",
                tenant_id=command.tenant_id,
                correlation_id=command.correlation_id,
                payload={
                    "orderId": str(result.order_id),
                    "authorizationRequestId": str(result.authorization_request_id),
                },
            )

        return result


def assess_order(**kwargs) -> AssessResult:
    """Functional façade for views / Celery."""
    cmd = AssessCommand(**kwargs)
    return PreAuthAssessService().assess(cmd)


__all__ = ["PreAuthAssessService", "assess_order", "OrderNotFound"]

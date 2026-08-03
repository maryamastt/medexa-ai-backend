"""
Fire Agent 1 (Eligibility) after claim assembly.
Uses ClaimStatusService for status moves — never raw claim.status assigns.
"""

from __future__ import annotations

from django.db.models import Q
from django.utils import timezone

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.models import AuditEvent
from apps.claims.models import Claim, Coverage
from apps.claims.services.status import claim_status_service
from apps.eligibility.models import EligibilityCheck


def kickoff_eligibility_agent(claim: Claim, *, actor=None) -> EligibilityCheck:
    """
    Transition ready_for_eligibility → eligibility_pending, run deterministic
    eligibility stub, then transition to ready_for_preauth / failed / human review.
    """
    claim = Claim.objects.select_related("coverage", "payer", "organization").get(
        pk=claim.pk
    )

    if claim.status == Claim.Status.READY_FOR_ELIGIBILITY:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.ELIGIBILITY_PENDING,
            actor=actor,
            reason="Eligibility agent started",
            source="agent",
        )
        claim.refresh_from_db()

    agent, _ = Agent.objects.get_or_create(
        agent_type=Agent.AgentType.ELIGIBILITY,
        defaults={"name": "Eligibility Agent", "version": "1.0.0"},
    )
    now = timezone.now()
    run = AgentRun.objects.create(
        claim=claim,
        agent=agent,
        mode=AgentRun.Mode.SHADOW,
        status=AgentRun.Status.RUNNING,
        started_at=now,
    )

    coverage = claim.coverage
    missing: list[str] = []
    if coverage is None:
        result = EligibilityCheck.Result.NEEDS_REVIEW
        missing.append("coverage")
        confidence = 0.4
        explanation = "No coverage linked to claim."
        next_status = Claim.Status.PENDING_HUMAN_REVIEW
    elif coverage.status != Coverage.Status.ACTIVE:
        result = EligibilityCheck.Result.NOT_ELIGIBLE
        confidence = 0.95
        explanation = f"Coverage status is {coverage.status}."
        next_status = Claim.Status.ELIGIBILITY_FAILED
    else:
        result = EligibilityCheck.Result.ELIGIBLE
        confidence = 0.9
        explanation = "Coverage active; deterministic eligibility passed."
        next_status = Claim.Status.READY_FOR_PREAUTH

    from apps.rules.models import Rule

    fired = list(
        Rule.objects.filter(
            status=Rule.Status.ACTIVE,
            is_active=True,
            workflow_step=Rule.WorkflowStep.ELIGIBILITY,
            effective_to__isnull=True,
        )
        .filter(Q(payer__isnull=True) | Q(payer=claim.payer))
        .values_list("rule_id", flat=True)
    )

    decision_map = {
        EligibilityCheck.Result.ELIGIBLE: AgentDecision.Decision.ELIGIBLE,
        EligibilityCheck.Result.NOT_ELIGIBLE: AgentDecision.Decision.NOT_ELIGIBLE,
        EligibilityCheck.Result.NEEDS_REVIEW: AgentDecision.Decision.NEEDS_REVIEW,
    }
    decision = AgentDecision.objects.create(
        agent_run=run,
        decision=decision_map[result],
        confidence_score=confidence,
        reasoning_text=explanation,
        missing_info=missing,
        recommended_action=(
            "Proceed to pre-auth"
            if result == EligibilityCheck.Result.ELIGIBLE
            else "Human review"
        ),
        approval_likelihood=confidence if result == EligibilityCheck.Result.ELIGIBLE else None,
    )
    if fired:
        decision.cited_rules.set(fired)

    run.status = AgentRun.Status.COMPLETED
    run.completed_at = timezone.now()
    run.save(update_fields=["status", "completed_at", "updated_at"])

    check = EligibilityCheck.objects.create(
        claim=claim,
        coverage=coverage,
        agent_run=run,
        result=result,
        confidence_score=confidence,
        missing_information=missing,
        cited_rule_ids=list(fired),
        explanation=explanation,
    )

    claim.refresh_from_db()
    if claim.status == Claim.Status.ELIGIBILITY_PENDING:
        claim_status_service.transition(
            claim,
            to_status=next_status,
            actor=actor,
            reason=f"Eligibility result={result}",
            source="agent",
        )

    if result == EligibilityCheck.Result.NEEDS_REVIEW:
        from apps.preauth.services import upsert_eligibility_inbox_item

        upsert_eligibility_inbox_item(claim)

    claim.refresh_from_db()
    claim.agent_recommendation = decision.decision
    claim.recommendation_score = confidence
    claim.payment_likelihood = (
        confidence if result == EligibilityCheck.Result.ELIGIBLE else max(0.2, 1 - confidence)
    )
    claim.save(
        update_fields=[
            "agent_recommendation",
            "recommendation_score",
            "payment_likelihood",
            "updated_at",
        ]
    )

    AuditEvent.objects.create(
        organization=claim.organization,
        actor=actor if getattr(actor, "pk", None) else None,
        actor_type="agent",
        action="eligibility.run",
        entity_type="EligibilityCheck",
        entity_id=str(check.id),
        claim_id=claim.claim_number,
        payload={"result": result, "confidence": confidence},
    )
    return check

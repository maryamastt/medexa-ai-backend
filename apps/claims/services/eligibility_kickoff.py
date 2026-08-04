"""
Fire Agent 1 (Eligibility) after claim assembly.
Uses ClaimStatusService for status moves — never raw claim.status assigns.
"""

from __future__ import annotations

from django.utils import timezone

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.models import AuditEvent
from apps.claims.models import Claim, Coverage
from apps.claims.services.status import claim_status_service
from apps.eligibility.models import EligibilityCheck
from apps.rules.citations import persist_rule_citations
from apps.rules.evaluation import evaluate_rules
from apps.rules.models import Rule
from apps.rules.services import rules_for_step


def _map_eligibility_outcome(claim, evaluation):
    """Map rule evaluation and coverage state to an EligibilityCheck outcome."""
    coverage = claim.coverage
    failed = evaluation.failed
    missing = list(evaluation.missing_documents)

    coverage_block_failure = any(
        not item.passed
        and item.action == Rule.Action.BLOCK
        and (
            "coverage_status" in item.evidence
            or "coverage_present" in item.evidence
            or "coverage" in item.message.lower()
        )
        for item in failed
    )

    if evaluation.has_block_failure:
        if coverage_block_failure or (
            coverage is not None and coverage.status != Coverage.Status.ACTIVE
        ):
            result = EligibilityCheck.Result.NOT_ELIGIBLE
            confidence = 0.9
            next_status = Claim.Status.ELIGIBILITY_FAILED
        else:
            result = EligibilityCheck.Result.NEEDS_REVIEW
            confidence = 0.55
            next_status = Claim.Status.PENDING_HUMAN_REVIEW
        if coverage is None and "coverage" not in missing:
            missing.append("coverage")
        explanation = (
            f"Rule evaluation failed (risk={evaluation.total_risk_score}). "
            + " ".join(item.message for item in failed[:3])
        )
        return result, confidence, missing, explanation, next_status

    if failed:
        explanation = (
            f"Eligibility passed with warnings (risk={evaluation.total_risk_score}). "
            + " ".join(item.message for item in failed[:3])
        )
        return (
            EligibilityCheck.Result.ELIGIBLE,
            max(0.6, 0.95 - 0.05 * len(failed)),
            missing,
            explanation,
            Claim.Status.READY_FOR_PREAUTH,
        )

    if not evaluation.evaluated:
        if coverage is None:
            return (
                EligibilityCheck.Result.NEEDS_REVIEW,
                0.4,
                ["coverage"],
                "No coverage linked to claim; no eligibility rules evaluated.",
                Claim.Status.PENDING_HUMAN_REVIEW,
            )
        if coverage.status != Coverage.Status.ACTIVE:
            return (
                EligibilityCheck.Result.NOT_ELIGIBLE,
                0.95,
                [],
                f"Coverage status is {coverage.status}.",
                Claim.Status.ELIGIBILITY_FAILED,
            )

    evaluated_count = len(evaluation.evaluated)
    explanation = (
        f"All {evaluated_count} eligibility rule(s) passed "
        f"(risk={evaluation.total_risk_score})."
        if evaluated_count
        else "Coverage active; no eligibility rules failed."
    )
    return (
        EligibilityCheck.Result.ELIGIBLE,
        0.9,
        [],
        explanation,
        Claim.Status.READY_FOR_PREAUTH,
    )


def kickoff_eligibility_agent(claim: Claim, *, actor=None) -> EligibilityCheck:
    """
    Transition ready_for_eligibility → eligibility_pending, run deterministic
    eligibility stub, then eligibility_done → ready_for_preauth (eligible)
    or eligibility_failed / pending_human_review.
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
    rules = list(
        rules_for_step(Rule.WorkflowStep.ELIGIBILITY, payer=claim.payer)
    )
    evaluation = evaluate_rules(claim, rules)
    result, confidence, missing, explanation, next_status = (
        _map_eligibility_outcome(claim, evaluation)
    )
    persist_rule_citations(run, evaluation)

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
        risk_flags=(
            [f"risk:{evaluation.total_risk_score}"]
            if evaluation.total_risk_score
            else []
        ),
        approval_likelihood=(
            confidence if result == EligibilityCheck.Result.ELIGIBLE else None
        ),
    )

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
        cited_rule_ids=[],
        explanation=explanation,
    )

    claim.refresh_from_db()
    if claim.status == Claim.Status.ELIGIBILITY_PENDING:
        # Eligible claims pass through eligibility_done (status catalog) then preauth.
        if next_status == Claim.Status.READY_FOR_PREAUTH:
            claim_status_service.transition(
                claim,
                to_status=Claim.Status.ELIGIBILITY_DONE,
                actor=actor,
                reason=f"Eligibility result={result}",
                source="agent",
            )
            claim.refresh_from_db()
            claim_status_service.transition(
                claim,
                to_status=Claim.Status.READY_FOR_PREAUTH,
                actor=actor,
                reason="Eligibility complete; ready for pre-auth",
                source="agent",
            )
        else:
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
        payload={
            "result": result,
            "confidence": confidence,
            "risk_score": evaluation.total_risk_score,
            "failed_rules": [item.rule_code for item in evaluation.failed],
        },
    )
    return check

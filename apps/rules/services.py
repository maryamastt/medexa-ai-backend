from datetime import date

from django.db.models import Q, QuerySet
from django.utils import timezone

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.rules.models import Rule

# Product AgentType value → Rule.workflow_step
WORKFLOW_BY_AGENT: dict[str, str] = {
    Agent.AgentType.ELIGIBILITY: Rule.WorkflowStep.ELIGIBILITY,
    Agent.AgentType.PREAUTH: Rule.WorkflowStep.PREAUTH,
    Agent.AgentType.SUBMISSION: Rule.WorkflowStep.SUBMISSION,
    Agent.AgentType.RECONCILIATION: Rule.WorkflowStep.RECONCILIATION,
    Agent.AgentType.DENIAL_APPEAL: Rule.WorkflowStep.DENIAL,
}


def normalize_workflow_step(value: str | None) -> str | None:
    if not value:
        return None
    v = value.strip().lower()
    aliases = {
        "appeals": Rule.WorkflowStep.DENIAL,
        "denial_appeal": Rule.WorkflowStep.DENIAL,
        "denial-appeals": Rule.WorkflowStep.DENIAL,
    }
    return aliases.get(v, v)


def rules_for_step(
    workflow_step: str,
    payer=None,
    *,
    as_of: date | None = None,
    code: str | None = None,
    code_system: str | None = None,
) -> QuerySet[Rule]:
    """
    Active rules for a workflow step.
    Includes global (payer=null) and payer-specific rules.
    """
    step = normalize_workflow_step(workflow_step)
    as_of = as_of or timezone.localdate()
    qs = Rule.objects.filter(is_active=True, workflow_step=step).filter(
        Q(effective_from__isnull=True) | Q(effective_from__lte=as_of),
        Q(effective_to__isnull=True) | Q(effective_to__gte=as_of),
    )
    if payer is not None:
        qs = qs.filter(Q(payer__isnull=True) | Q(payer=payer))
    else:
        qs = qs.filter(payer__isnull=True)
    if code:
        qs = qs.filter(Q(code__isnull=True) | Q(code="") | Q(code=code))
    if code_system:
        qs = qs.filter(Q(code_system="") | Q(code_system=code_system))
    return qs.select_related("payer", "organization")


def rules_for_agent(agent_type: str, payer=None, *, as_of: date | None = None):
    step = WORKFLOW_BY_AGENT.get(agent_type)
    if not step:
        return Rule.objects.none()
    return rules_for_step(step, payer=payer, as_of=as_of)


def run_agent_stub_with_rules(
    *,
    claim,
    agent_type: str,
    agent_name: str,
    decision_value: str = AgentDecision.Decision.NEEDS_REVIEW,
    reasoning: str | None = None,
):
    """
    Basic wire for any agent: load rules for its workflow step, create run + decision,
    cite matching rules. Used by Phase 2 stubs and as shared pattern.
    """
    agent, _ = Agent.objects.get_or_create(
        agent_type=agent_type,
        defaults={"name": agent_name, "version": "1.0.0"},
    )
    run = AgentRun.objects.create(
        claim=claim,
        agent=agent,
        mode=AgentRun.Mode.SHADOW,
        status=AgentRun.Status.RUNNING,
        started_at=timezone.now(),
    )
    rules = list(rules_for_agent(agent_type, payer=claim.payer))
    rule_ids = [r.pk for r in rules]
    step = WORKFLOW_BY_AGENT.get(agent_type, "")
    text = reasoning or (
        f"Evaluated {len(rules)} active rule(s) for workflow_step={step}."
        if rules
        else f"No active rules for workflow_step={step}."
    )
    # Escalate severity if any BLOCK rules present
    if any(r.action == Rule.Action.BLOCK for r in rules):
        decision_value = AgentDecision.Decision.NEEDS_REVIEW
        text = f"BLOCK rule(s) present. {text}"

    decision = AgentDecision.objects.create(
        agent_run=run,
        decision=decision_value,
        confidence_score=0.7 if rules else 0.5,
        reasoning_text=text,
        recommended_action="Review cited rules" if rules else "Proceed",
        missing_info=[],
        risk_flags=["block_rule"] if any(r.action == Rule.Action.BLOCK for r in rules) else [],
    )
    if rule_ids:
        decision.cited_rules.set(rule_ids)

    run.status = AgentRun.Status.COMPLETED
    run.completed_at = timezone.now()
    run.save(update_fields=["status", "completed_at"])

    return {
        "agent_run_id": run.id,
        "agent_decision_id": decision.id,
        "decision": decision.decision,
        "workflow_step": step,
        "cited_rule_ids": rule_ids,
        "rule_count": len(rule_ids),
        "reasoning": text,
        "rules": [
            {
                "rule_id": r.rule_id,
                "rule_code": r.rule_code,
                "rule_type": r.rule_type,
                "action": r.action,
                "severity": r.severity,
                "code": r.code,
            }
            for r in rules
        ],
    }

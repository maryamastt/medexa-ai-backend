from datetime import date

from django.db import transaction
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

_PUBLISH_FIELDS = (
    "organization",
    "name",
    "rule_type",
    "workflow_step",
    "payer",
    "code_system",
    "code",
    "condition_json",
    "action",
    "severity",
    "source",
    "effective_from",
    "created_by",
)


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


def live_rule_for_code(rule_code: str) -> Rule | None:
    """Current inplace rule: same code with effective_to null."""
    return (
        Rule.objects.filter(rule_code=rule_code, effective_to__isnull=True)
        .order_by("-rule_id")
        .first()
    )


def retire_rule(rule: Rule, *, as_of: date | None = None) -> Rule:
    """
    Discontinue a rule with no successor.
    status=retired — no active replacement for this logic.
    """
    as_of = as_of or timezone.localdate()
    rule.status = Rule.Status.RETIRED
    rule.is_active = False
    if rule.effective_to is None:
        rule.effective_to = as_of
    rule.save(
        update_fields=["status", "is_active", "effective_to", "updated_at"]
    )
    return rule


@transaction.atomic
def publish_or_replace_rule(*, rule_code: str, **fields) -> Rule:
    """
    Create a live rule, or replace the current live row for the same rule_code.

    - Previous live row → status=replaced, effective_to=today (kept in DB).
    - New row → status=active, effective_to=null.
    Use retire_rule() when discontinuing with no replacement.
    """
    as_of = timezone.localdate()
    payload = {k: fields[k] for k in _PUBLISH_FIELDS if k in fields}

    if "effective_from" not in payload or payload.get("effective_from") is None:
        payload["effective_from"] = as_of

    previous = live_rule_for_code(rule_code)
    # Close previous first so partial unique (rule_code WHERE effective_to IS NULL) allows insert.
    if previous is not None:
        previous.status = Rule.Status.REPLACED
        previous.is_active = False
        previous.effective_to = as_of
        previous.save(
            update_fields=["status", "is_active", "effective_to", "updated_at"]
        )

    new_rule = Rule.objects.create(
        rule_code=rule_code,
        status=Rule.Status.ACTIVE,
        is_active=True,
        effective_to=None,
        **payload,
    )

    if previous is not None:
        previous.superseded_by = new_rule
        previous.save(update_fields=["superseded_by", "updated_at"])

    return new_rule


def rules_for_step(
    workflow_step: str,
    payer=None,
    *,
    as_of: date | None = None,
    code: str | None = None,
    code_system: str | None = None,
) -> QuerySet[Rule]:
    """
    Live rules for a workflow step (status=active).
    Includes global (payer=null) and payer-specific rules.
    """
    step = normalize_workflow_step(workflow_step)
    as_of = as_of or timezone.localdate()
    qs = Rule.objects.filter(
        status=Rule.Status.ACTIVE,
        is_active=True,
        workflow_step=step,
    ).filter(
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
    # Do not write AgentDecision.cited_rules — rule PASS/FAIL SSOT is RuleCitation.
    # Stubs do not run evaluate_rules yet, so no citations until those agents are wired.

    run.status = AgentRun.Status.COMPLETED
    run.completed_at = timezone.now()
    run.save(update_fields=["status", "completed_at"])

    from apps.rules.citations import rule_ids_for_run

    cited_from_run = rule_ids_for_run(run)
    return {
        "agent_run_id": run.id,
        "agent_decision_id": decision.id,
        "decision": decision.decision,
        "workflow_step": step,
        "cited_rule_ids": cited_from_run,
        "rule_count": len(cited_from_run),
        "loaded_rule_count": len(rule_ids),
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

"""Learned rules from divergences: scenario key, threshold count, activate/decline/modify."""

from __future__ import annotations

import hashlib

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.agents.models import Divergence, HumanReview
from apps.rules.models import Rule
from apps.rules.services import WORKFLOW_BY_AGENT, normalize_workflow_step

LEARNED_THRESHOLD = 3


def build_scenario_key(
    *,
    organization_id,
    payer_id,
    workflow_step: str | None,
    agent_decision: str,
    correction_category: str,
    code: str | None = None,
    human_decision: str | None = None,
) -> str:
    step = normalize_workflow_step(workflow_step) or ""
    code_part = (code or "").strip()
    human_part = (human_decision or "").strip()
    return "|".join(
        [
            str(organization_id or 0),
            str(payer_id or 0),
            step,
            agent_decision or "",
            correction_category or "",
            code_part,
            human_part,
        ]
    )


def scenario_key_for_divergence(
    divergence: Divergence,
    *,
    code: str | None = None,
    human_decision: str | None = None,
) -> str:
    claim = divergence.claim
    review = divergence.human_review
    decision = divergence.agent_decision
    if not code:
        code = ""
        line = claim.lines.exclude(cpt_code="").order_by("line_number").first()
        if line:
            code = line.cpt_code
    if not human_decision:
        human_decision = ""
        if review is not None:
            human_decision = (review.override_reason or "").strip()
    step = divergence.workflow_step
    if not step and decision.agent_run_id:
        agent = getattr(decision.agent_run, "agent", None)
        if agent:
            step = WORKFLOW_BY_AGENT.get(agent.agent_type, "")
    return build_scenario_key(
        organization_id=claim.organization_id,
        payer_id=claim.payer_id,
        workflow_step=step,
        agent_decision=decision.decision,
        correction_category=review.correction_category if review else "",
        code=code,
        human_decision=human_decision,
    )


def rule_code_for_scenario(scenario_key: str) -> str:
    digest = hashlib.sha1(scenario_key.encode("utf-8")).hexdigest()[:10].upper()
    return f"LRN-{digest}"


def count_supporting_divergences(scenario_key: str) -> int:
    return Divergence.objects.filter(
        scenario_key=scenario_key,
        resolution=Divergence.Resolution.HUMAN_CORRECT,
        status__in={
            Divergence.Status.RESOLVED,
            Divergence.Status.LEARNED_RULE_CREATED,
        },
    ).count()


def pending_rule_for_scenario(scenario_key: str) -> Rule | None:
    return (
        Rule.objects.filter(
            scenario_key=scenario_key,
            source=Rule.Source.DIVERGENCE,
            status=Rule.Status.PENDING,
            effective_to__isnull=True,
        )
        .order_by("-rule_id")
        .first()
    )


def _draft_condition(divergence: Divergence, candidate: dict) -> dict:
    review = divergence.human_review
    base = dict(candidate.get("condition_json") or {})
    base.setdefault(
        "learned_from",
        {
            "override_reason": getattr(review, "override_reason", "") or "",
            "correction_category": getattr(review, "correction_category", "") or "",
            "comments": getattr(review, "comments", "") or "",
            "agent_decision": divergence.agent_decision.decision,
        },
    )
    return base


@transaction.atomic
def process_human_correct_divergence(
    divergence: Divergence,
    *,
    profile=None,
    candidate: dict | None = None,
    force_create: bool = False,
) -> dict:
    """
    After resolution=human_correct:
    - set scenario_key
    - count matching resolved divergences
    - at threshold (or force_create): create/link pending MEDEXA learned rule
    """
    candidate = candidate or {}
    code = candidate.get("code")
    human_decision = candidate.get("human_decision")
    key = scenario_key_for_divergence(
        divergence, code=code, human_decision=human_decision
    )
    divergence.scenario_key = key
    if not divergence.workflow_step:
        step = normalize_workflow_step(candidate.get("workflow_step"))
        if not step and divergence.agent_decision.agent_run_id:
            agent = divergence.agent_decision.agent_run.agent
            step = WORKFLOW_BY_AGENT.get(agent.agent_type, "")
        divergence.workflow_step = step or ""

    # Persist scenario before counting (include this divergence once resolved)
    divergence.resolution = Divergence.Resolution.HUMAN_CORRECT
    if divergence.status == Divergence.Status.OPEN:
        divergence.status = Divergence.Status.RESOLVED
    divergence.save(
        update_fields=[
            "scenario_key",
            "workflow_step",
            "resolution",
            "status",
            "updated_at",
        ]
    )

    support = count_supporting_divergences(key)
    existing_pending = pending_rule_for_scenario(key)
    existing_active = (
        Rule.objects.filter(
            scenario_key=key,
            source=Rule.Source.DIVERGENCE,
            status=Rule.Status.ACTIVE,
            is_active=True,
            effective_to__isnull=True,
        )
        .order_by("-rule_id")
        .first()
    )

    result = {
        "scenario_key": key,
        "support_count": support,
        "threshold": LEARNED_THRESHOLD,
        "learned_rule_id": None,
        "learned_rule_status": None,
        "created": False,
    }

    if existing_active:
        divergence.learned_rule = existing_active
        divergence.status = Divergence.Status.LEARNED_RULE_CREATED
        divergence.save(update_fields=["learned_rule", "status", "updated_at"])
        existing_active.support_count = support
        existing_active.save(update_fields=["support_count", "updated_at"])
        result["learned_rule_id"] = existing_active.pk
        result["learned_rule_status"] = existing_active.status
        return result

    if existing_pending:
        divergence.learned_rule = existing_pending
        divergence.status = Divergence.Status.LEARNED_RULE_CREATED
        divergence.save(update_fields=["learned_rule", "status", "updated_at"])
        existing_pending.support_count = support
        existing_pending.save(update_fields=["support_count", "updated_at"])
        result["learned_rule_id"] = existing_pending.pk
        result["learned_rule_status"] = existing_pending.status
        return result

    if support < LEARNED_THRESHOLD and not force_create:
        return result

    step = normalize_workflow_step(
        candidate.get("workflow_step") or divergence.workflow_step
    )
    action = candidate.get("action", Rule.Action.FLAG)
    if action not in Rule.Action.values:
        action = Rule.Action.FLAG
    severity = candidate.get("severity", Rule.Severity.MEDIUM)
    if severity not in Rule.Severity.values:
        severity = Rule.Severity.MEDIUM

    rule_code = candidate.get("rule_code") or rule_code_for_scenario(key)
    # Close any declined/retired live row with same code so unique allows insert
    live = (
        Rule.objects.filter(rule_code=rule_code, effective_to__isnull=True)
        .exclude(status=Rule.Status.PENDING)
        .first()
    )
    if live and live.status in {Rule.Status.DECLINED, Rule.Status.RETIRED}:
        live.effective_to = timezone.localdate()
        live.save(update_fields=["effective_to", "updated_at"])

    name = candidate.get("name") or (
        f"Learned: {divergence.human_review.correction_category or 'correction'} "
        f"({support} supports)"
    )
    rule = Rule.objects.create(
        organization=divergence.claim.organization,
        rule_code=rule_code,
        name=name[:255],
        rule_type=Rule.RuleType.MEDEXA,
        workflow_step=step,
        payer=divergence.claim.payer,
        code_system=candidate.get("code_system", ""),
        code=candidate.get("code") or (code or None),
        condition_json=_draft_condition(divergence, candidate),
        action=action,
        severity=severity,
        source=Rule.Source.DIVERGENCE,
        status=Rule.Status.PENDING,
        is_active=False,
        effective_from=None,
        effective_to=None,
        scenario_key=key,
        support_count=support,
        source_divergence=divergence,
        created_by=profile,
    )
    divergence.learned_rule = rule
    divergence.learned_rule_candidate = candidate
    divergence.status = Divergence.Status.LEARNED_RULE_CREATED
    divergence.save(
        update_fields=[
            "learned_rule",
            "learned_rule_candidate",
            "status",
            "updated_at",
        ]
    )
    # Attach prior supporting divergences to this rule
    Divergence.objects.filter(
        scenario_key=key,
        resolution=Divergence.Resolution.HUMAN_CORRECT,
    ).filter(
        Q(learned_rule__isnull=True) | Q(pk=divergence.pk)
    ).update(learned_rule=rule)

    result["learned_rule_id"] = rule.pk
    result["learned_rule_status"] = rule.status
    result["created"] = True
    return result


@transaction.atomic
def activate_learned_rule(rule: Rule) -> Rule:
    if rule.source != Rule.Source.DIVERGENCE:
        raise ValueError("Only divergence-sourced rules can use learned activate.")
    if rule.status not in {Rule.Status.PENDING, Rule.Status.DECLINED}:
        raise ValueError(f"Cannot activate rule in status={rule.status}.")
    as_of = timezone.localdate()
    rule.status = Rule.Status.ACTIVE
    rule.is_active = True
    if rule.effective_from is None:
        rule.effective_from = as_of
    rule.effective_to = None
    rule.save(
        update_fields=[
            "status",
            "is_active",
            "effective_from",
            "effective_to",
            "updated_at",
        ]
    )
    return rule


@transaction.atomic
def decline_learned_rule(rule: Rule) -> Rule:
    if rule.source != Rule.Source.DIVERGENCE:
        raise ValueError("Only divergence-sourced rules can be declined.")
    if rule.status not in {Rule.Status.PENDING, Rule.Status.ACTIVE}:
        raise ValueError(f"Cannot decline rule in status={rule.status}.")
    as_of = timezone.localdate()
    rule.status = Rule.Status.DECLINED
    rule.is_active = False
    if rule.effective_to is None:
        rule.effective_to = as_of
    rule.save(
        update_fields=["status", "is_active", "effective_to", "updated_at"]
    )
    return rule


@transaction.atomic
def modify_learned_rule(rule: Rule, updates: dict, *, activate: bool = False) -> Rule:
    if rule.source != Rule.Source.DIVERGENCE:
        raise ValueError("Only divergence-sourced rules can be modified this way.")
    if rule.status not in {Rule.Status.PENDING, Rule.Status.DECLINED}:
        raise ValueError(f"Cannot modify rule in status={rule.status}.")
    allowed = {
        "name",
        "workflow_step",
        "payer",
        "code_system",
        "code",
        "condition_json",
        "action",
        "severity",
    }
    for key, value in updates.items():
        if key in allowed:
            setattr(rule, key, value)
    rule.save()
    if activate:
        return activate_learned_rule(rule)
    return rule

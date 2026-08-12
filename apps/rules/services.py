"""Rules services — slimmed for new Rule model (no AgentRun / RuleCitation)."""

from __future__ import annotations

from django.db import transaction
from django.db.models import Q, QuerySet,Max
from django.utils import timezone

from apps.common.enums import RuleStatus, WorkflowStep
from apps.rules.models import Rule

WORKFLOW_BY_AGENT: dict[str, str] = {
    "eligibility": WorkflowStep.ELIGIBILITY,
    "preauth": WorkflowStep.PRE_AUTHORIZATION,
    "pre_authorization": WorkflowStep.PRE_AUTHORIZATION,
}


def normalize_workflow_step(value: str | None) -> str | None:
    if not value:
        return None
    v = value.strip().lower().replace("-", "_").replace(" ", "_")
    aliases = {
        "eligibility": WorkflowStep.ELIGIBILITY,
        "preauth": WorkflowStep.PRE_AUTHORIZATION,
        "pre_auth": WorkflowStep.PRE_AUTHORIZATION,
        "pre_authorization": WorkflowStep.PRE_AUTHORIZATION,
        "prior_auth": WorkflowStep.PRE_AUTHORIZATION,
    }
    if v in aliases:
        return aliases[v]
    # Pass through if already a valid choice value.
    valid = {c.value for c in WorkflowStep}
    return value if value in valid else aliases.get(v, value)


def live_rule_for_code(rule_code: str) -> Rule | None:
    return (
        Rule.objects.filter(code=rule_code, effective_to__isnull=True, deleted_at__isnull=True)
        .order_by("-created_at")
        .first()
    )


def rules_for_step(
    workflow_step: str,
    *,
    tenant_id=None,
    payer: str | None = None,
) -> QuerySet[Rule]:
    step = normalize_workflow_step(workflow_step) or workflow_step
    qs = Rule.objects.filter(
        workflow_step=step,
        status=RuleStatus.ACTIVE,
        deleted_at__isnull=True,
    ).filter(Q(tenant_id=tenant_id) | Q(tenant__isnull=True))
    if payer:
        qs = qs.filter(Q(payer=payer) | Q(payer__isnull=True) | Q(payer=""))
    return qs


@transaction.atomic
def publish_or_replace_rule(*, rule_code: str, **data) -> Rule:
    data = dict(data)
    data.pop("status", None)
    existing = live_rule_for_code(rule_code)
    if existing:
        for key, value in data.items():
            if hasattr(existing, key):
                setattr(existing, key, value)
        existing.status = RuleStatus.ACTIVE
        existing.effective_to = None
        existing.save()
        return existing
    return Rule.objects.create(
        code=rule_code,
        status=RuleStatus.ACTIVE,
        scope=data.get("scope") or "",
        condition=str(data.get("condition") or data.get("condition_json") or ""),
        handling=str(data.get("handling") or data.get("action") or ""),
        provenance=str(data.get("provenance") or data.get("source") or "medexa"),
        workflow_step=data.get("workflow_step") or WorkflowStep.ELIGIBILITY,
        payer=data.get("payer"),
        tenant=data.get("tenant"),
        source=data.get("source") or "medexa",
        effective_from=data.get("effective_from"),
        created_by=str(data.get("created_by") or ""),
        # Structured selector (API spec §5.10) — WP-105's matcher filters on
        # these, so a newly-created rule needs them from day one, not just on
        # a later edit (the `existing` branch above already picks up any key
        # via setattr/hasattr; create() needs each field named explicitly).
        procedure_codes=data.get("procedure_codes") or [],
        encounter_class=data.get("encounter_class"),
        facility_id=data.get("facility_id"),
    )


@transaction.atomic
def retire_rule(rule: Rule) -> Rule:
    rule.status = RuleStatus.RETIRED
    rule.effective_to = timezone.localdate()
    rule.save(update_fields=["status", "effective_to", "updated_at"])
    return rule

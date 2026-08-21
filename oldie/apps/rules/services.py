"""
apps/rules/services.py

Write side of Group K — LLD §3.3.10, API Spec §5.10.

Command-Query Separation: everything here mutates. Reads live in selectors.py,
matching and orchestration in matching.py / evaluation.py. A function that only
returns rows does not belong in this file.

Every write runs the same two gates a WP-106 learned rule runs (learned.py):
validate_condition() on the text, then validate_no_conflicts() on the assembled
rule. A hand-authored rule is not more trustworthy than a machine-authored one —
it is just differently wrong — so it goes through the same door.
"""
from __future__ import annotations

import uuid
from datetime import date

from django.db import transaction
from django.db.models import QuerySet
from django.utils import timezone

from apps.common.enums import RuleSource, RuleStatus, WorkflowStep
from apps.rules.conditions import validate_condition
from apps.rules.conflicts import validate_no_conflicts
from apps.rules.models import Rule

WORKFLOW_BY_AGENT: dict[str, str] = {
    "eligibility": WorkflowStep.ELIGIBILITY,
    "preauth": WorkflowStep.PRE_AUTHORIZATION,
    "pre_authorization": WorkflowStep.PRE_AUTHORIZATION,
}

_WORKFLOW_ALIASES: dict[str, str] = {
    "eligibility": WorkflowStep.ELIGIBILITY,
    "preauth": WorkflowStep.PRE_AUTHORIZATION,
    "pre_auth": WorkflowStep.PRE_AUTHORIZATION,
    "pre_authorization": WorkflowStep.PRE_AUTHORIZATION,
    "prior_auth": WorkflowStep.PRE_AUTHORIZATION,
}


def normalize_workflow_step(value: str | None) -> str | None:
    """
    Accept the several spellings callers use for one workflow step.

    A tolerant edge with a strict core: many spellings come in, exactly one
    canonical value goes to the database. Without this, "pre-auth" and
    "Pre-Authorization" become two different values in an indexed column and
    half your rules stop matching for reasons nobody can see.
    """
    if not value:
        return None
    if value in WorkflowStep.values:
        return value
    key = value.strip().lower().replace("-", "_").replace(" ", "_")
    return _WORKFLOW_ALIASES.get(key, value)


def rules_for_step(
    workflow_step: str,
    *,
    tenant_id: uuid.UUID | None = None,
    payer: str | None = None,
) -> QuerySet[Rule]:
    """
    Deprecated — delegates to selectors.select_candidate_rules().

    Kept as a thin shim rather than deleted so existing import sites keep
    working, but the body is gone: it used to reimplement the same three-way
    tenant/payer/status filter, which meant two definitions of "which rules
    apply" that could drift apart. Deprecate by delegation; the duplication is
    what was dangerous, not the name.

    New code should build a RuleContext and call evaluate_rules().
    """
    from apps.rules.selectors import RuleContext, select_candidate_rules

    return select_candidate_rules(
        RuleContext(
            workflow_step=normalize_workflow_step(workflow_step) or workflow_step,
            tenant_id=tenant_id,
            payer=payer,
        )
    )


def live_rule_for_code(
    code: str, *, tenant_id: uuid.UUID | None = None
) -> Rule | None:
    """
    The current rule for a code within one tenant, or None.

    tenant_id is required-by-keyword and part of the lookup because the unique
    constraint is (tenant, code), not code alone — two tenants may legitimately
    both own a rule called "MRI-001". The previous version filtered on code
    only, so it could return another tenant's rule and an edit would silently
    overwrite it. Tenant scoping is not optional in a multi-tenant table.
    """
    return (
        Rule.objects.filter(
            code=code, tenant_id=tenant_id, deleted_at__isnull=True
        )
        .order_by("-created_at")
        .first()
    )


@transaction.atomic
def publish_or_replace_rule(
    *,
    code: str,
    workflow_step: str,
    scope: str,
    condition: str,
    handling: str,
    tenant_id: uuid.UUID | None = None,
    payer: str | None = None,
    provenance: str = "",
    effective_from: date | None = None,
    effective_to: date | None = None,
    actor: str = "",
) -> tuple[Rule, bool]:
    """
    Create or update a hand-authored Medexa rule — API Spec §5.10.

    Returns (rule, created) so the caller can answer 201 vs 200 honestly
    instead of guessing, the same shape as Django's own get_or_create.

    Explicit keyword parameters replace the previous **data catch-all. That
    version forwarded whatever it was handed straight into Rule.objects.create(),
    including three fields that do not exist on the model
    (procedure_codes / encounter_class / facility_id), so every call raised
    TypeError. A named signature makes that class of mistake impossible: an
    unknown field is now caught at the call site, not at the database.

    source is hard-coded to Medexa and status to Active. This function is the
    hand-authoring path; only learned.py may write source=Learned, and only
    activate_learned_rule() may move a quarantined rule to Active. Letting a
    caller choose either would reopen the hole read_only_fields closes.
    """
    validate_condition(condition)

    step = normalize_workflow_step(workflow_step) or workflow_step
    existing = live_rule_for_code(code, tenant_id=tenant_id)
    rule = existing or Rule(code=code, tenant_id=tenant_id)

    rule.workflow_step = step
    rule.scope = scope
    rule.condition = condition
    rule.handling = handling
    rule.payer = payer or None
    rule.provenance = provenance or rule.provenance or "Medexa business rule"
    rule.source = RuleSource.MEDEXA
    rule.status = RuleStatus.ACTIVE
    rule.effective_from = effective_from
    rule.effective_to = effective_to
    rule.updated_by = actor
    if existing is None:
        rule.created_by = actor

    validate_no_conflicts(rule)
    rule.save()
    return rule, existing is None


@transaction.atomic
def retire_rule(rule: Rule, *, actor: str = "") -> Rule:
    """
    Take a rule out of service — LLD §3.5.

    Soft, not deleted: status becomes Retired and effective_to closes today, so
    selectors.py stops selecting it while every past decision that cited it stays
    replayable. Hard-deleting a rule would orphan the audit trail of every
    authorization it ever produced.
    """
    rule.status = RuleStatus.RETIRED
    rule.effective_to = timezone.localdate()
    rule.updated_by = actor
    rule.save(
        update_fields=["status", "effective_to", "updated_by", "updated_at"]
    )
    return rule
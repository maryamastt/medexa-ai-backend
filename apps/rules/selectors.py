"""
apps/rules/selectors.py

Read-only query layer for Group K — LLD §3.3.10, SOW WP-105 (deterministic
rule matching). Everything here only reads and returns data; nothing saves,
creates, or mutates a row. That split is a real principle — Command-Query
Separation (CQS) — and apps/rules/services.py is where writes belong.

RuleContext is the one shape any caller needs to know about to ask "which
rules apply right now?". An agent never touches the Rule/AdmissionRule ORM
models or writes a Q() filter itself; it builds a RuleContext and hands it
to the select_* functions below. That narrow, typed contract is what makes
it safe to let a non-deterministic LLM-driven agent be the caller at all.
"""
from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from django.db.models import Q, QuerySet

from apps.common.enums import RuleStatus
from apps.rules.models import AdmissionRule, Rule


class _Scoreable(Protocol):
    """
    Structural type for "anything specificity() can score". Rule and
    AdmissionRule share no common Django base class (deliberately separate
    tables, LLD pp.41-44), so this names the three attributes both happen
    to have, instead of forcing an artificial shared parent onto two models
    that are genuinely different shapes.
    """

    tenant_id: uuid.UUID | None
    payer: str | None
    condition: str


@dataclass(frozen=True, slots=True)
class RuleContext:
    """
    One immutable snapshot of "the situation" to check rules against —
    WP-105. workflow_step/tenant_id/payer are matched as real indexed SQL
    WHERE clauses by the select_* functions below; facts is an open-ended
    bag that evaluate_condition() reads via dotted paths
    (documents.imaging_report, age, diagnosis_code, ...) and is never used
    for database filtering.
    """

    workflow_step: str
    tenant_id: uuid.UUID | None = None
    payer: str | None = None
    facts: Mapping[str, Any] = field(default_factory=dict)

    def as_mapping(self) -> Mapping[str, Any]:
        """
        What evaluate_condition() actually receives: every fact, plus
        payer/workflow_step themselves so a condition can reference them
        directly too (e.g. `payer == "Daman" and age >= 65`).
        """
        return {**self.facts, "payer": self.payer, "workflow_step": self.workflow_step}


def specificity(rule: _Scoreable) -> int:
    """
    WP-105 precedence: a payer-specific rule outranks a payer-agnostic one,
    and a tenant-specific rule outranks a global one. Score = how many of
    those "narrowed on purpose" dimensions are set, 0 to 3. An exact tie is
    a genuine conflict for matching.py to flag, not something to break
    silently here.
    """
    score = 0
    if rule.tenant_id is not None:
        score += 1
    if rule.payer:
        score += 1
    # .strip() for the same reason `if rule.payer` is a truthiness test rather
    # than `is not None`: a whitespace-only condition is a third spelling of
    # "no boolean gate". evaluate_condition() strips before parsing, so "   "
    # always returns True and gates nothing. Scoring it 1 would let an invisible
    # space outrank an otherwise identical rule — and because conflicts.py
    # imports this same function, put the two in different tiers at authoring
    # time as well, so the clash would never even be flagged for review.
    if rule.condition.strip():
        score += 1
    return score


def _global_or_match(field_name: str, value: Any) -> Q:
    """
    One column, two acceptable states: this exact value, or NULL (LLD's own
    wording for "applies to every value of this column"). Written once so
    the select_* functions don't repeat the same two-sided check with
    multiple chances to get one subtly wrong.
    """
    return Q(**{field_name: value}) | Q(**{f"{field_name}__isnull": True})


def select_candidate_rules(context: RuleContext) -> QuerySet[Rule]:
    """
    First-pass filter — WP-105's own ordering: narrow by the indexed columns
    before a single condition string gets parsed. Every row returned still
    needs evaluate_condition(row.condition, context.as_mapping()) afterward;
    this only rules out what the database can already prove doesn't apply.
    """
    return Rule.objects.filter(
        _global_or_match("tenant_id", context.tenant_id),
        _global_or_match("payer", context.payer),
        workflow_step=context.workflow_step,
        status=RuleStatus.ACTIVE,
        deleted_at__isnull=True,
    )


def select_candidate_admission_rules(context: RuleContext) -> QuerySet[AdmissionRule]:
    """
    Same idea against admission_rule — LLD p.44, WP-104. Three deliberate
    differences from select_candidate_rules above, all driven by the actual
    schema: no workflow_step filter (that column doesn't exist here), no
    deleted_at filter (removed from this table in migration 0005), and payer
    matched exactly rather than "or NULL" (AdmissionRule.payer is NOT NULL,
    so a payer-agnostic admission rule cannot exist).
    """
    return AdmissionRule.objects.filter(
        _global_or_match("tenant_id", context.tenant_id),
        payer=context.payer,
        status=RuleStatus.ACTIVE,
    )
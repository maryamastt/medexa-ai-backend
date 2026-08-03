"""Persist RuleCitation rows from an evaluation result (Claim Room)."""

from __future__ import annotations

import json

from django.db import transaction

from apps.rules.evaluation import RuleEvaluationResult
from apps.rules.models import RuleCitation


@transaction.atomic
def persist_rule_citations(agent_run, evaluation: RuleEvaluationResult) -> list[RuleCitation]:
    """
    Create one RuleCitation per evaluated rule for this agent run.
    Replaces any prior citations for the same run (re-runs stay clean).
    """
    RuleCitation.objects.filter(agent_run=agent_run).delete()
    created: list[RuleCitation] = []
    for item in evaluation.evaluated:
        detail = item.message or ""
        if item.evidence:
            try:
                evidence_snip = json.dumps(item.evidence, default=str)[:2000]
                detail = f"{detail}\n{evidence_snip}".strip()
            except (TypeError, ValueError):
                pass
        created.append(
            RuleCitation(
                agent_run=agent_run,
                rule_id=item.rule_id,
                result=(
                    RuleCitation.Result.PASS
                    if item.passed
                    else RuleCitation.Result.FAIL
                ),
                detail=detail[:10000],
            )
        )
    if created:
        RuleCitation.objects.bulk_create(created)
    return created


def rule_ids_for_run(agent_run) -> list[int]:
    """Rule PKs for a run from RuleCitation (API backward-compat; SSOT for rule results)."""
    if agent_run is None:
        return []
    return list(
        RuleCitation.objects.filter(agent_run=agent_run)
        .order_by("citation_id")
        .values_list("rule_id", flat=True)
    )

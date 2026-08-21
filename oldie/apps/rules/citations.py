"""RuleCitation removed — stubs keep import sites working."""

from __future__ import annotations

from apps.rules.evaluation import RuleEvaluationResult


def persist_rule_citations(agent_run, evaluation: RuleEvaluationResult) -> list:
    """No-op: RuleCitation table deleted in schema rewrite."""
    return []


def rule_ids_for_run(agent_run) -> list:
    """No-op: RuleCitation table deleted."""
    return []

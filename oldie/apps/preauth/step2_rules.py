"""WP-63/64/65 — Run Group K evaluate_rules; project to RuleLayerBundle."""

from __future__ import annotations

from apps.common.enums import CitationSource, RuleLayer, WorkflowStep
from apps.preauth.types import ClinicalSnapshot, RuleCitationView, RuleLayerBundle
from apps.rules.evaluation import evaluate_rules
from apps.rules.selectors import RuleContext


def _layer_for_citation_source(source: str) -> str:
    if source == CitationSource.LEARNED:
        return RuleLayer.LEARNED
    if source in {CitationSource.REGULATORY, CitationSource.BRVR}:
        return RuleLayer.REGULATORY
    return RuleLayer.MEDEXA_BUSINESS


def evaluate_for_snapshot(snapshot: ClinicalSnapshot) -> RuleLayerBundle:
    """
    Agentic tool boundary: agent builds RuleContext; Group K owns matching.
    LLM never calls ORM rule tables directly (selectors.py CQS contract).
    """
    ctx = RuleContext(
        workflow_step=WorkflowStep.PRE_AUTHORIZATION,
        tenant_id=snapshot.tenant_id,
        payer=snapshot.payer_code,
        facts=snapshot.as_rule_facts(),
    )
    result = evaluate_rules(ctx)
    citations: list[RuleCitationView] = []
    for layer in result.layers:
        for c in layer.citations:
            citations.append(
                RuleCitationView(
                    source=c.source,
                    code=c.code,
                    outcome=c.outcome,
                    text=c.text,
                    layer=_layer_for_citation_source(c.source),
                    rule_id=c.rule_id,
                    ruleset_version=c.ruleset_version or "",
                )
            )
    return RuleLayerBundle(
        overall_outcome=result.outcome,
        as_of=result.as_of,
        citations=tuple(citations),
        needs_escalation=result.needs_escalation,
        blocked=result.blocked,
    )

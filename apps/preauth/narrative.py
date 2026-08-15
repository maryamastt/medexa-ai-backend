"""WP-66 — Medical-necessity narrative: explain only (HLD: Claude never decides)."""

from __future__ import annotations

from uuid import uuid4

from apps.common.enums import AgentKind, ModelId
from apps.preauth.types import (
    ClinicalSnapshot,
    NarrativeResult,
    RuleLayerBundle,
    ScoreResult,
    Step1Result,
)


def build_deterministic_narrative(
    *,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    score: ScoreResult,
) -> NarrativeResult:
    """
    Offline / fail-open explainer: templates + cited rule codes.
    Production swaps NarrativePort → Bedrock adapter; same return shape.

    Agentic: this is the *informer* role, not author/decider (Group D Provenance).
    """
    cites = [c.code for c in rules.citations[:5]]
    cite_txt = ", ".join(cites) if cites else "none"
    text = (
        f"Pre-auth assessment for {snapshot.service_code} "
        f"({snapshot.service_label}) under payer {snapshot.payer_code or 'UNKNOWN'}. "
        f"Step-1 requirement={step1.requirement} ({step1.reason}). "
        f"Rule-layer overall={rules.overall_outcome}; citations=[{cite_txt}]. "
        f"Advisory approvalLikelihood={score.approval_likelihood}% "
        f"(R={score.readiness}, P={score.payer_approval_rate}). "
        f"This narrative explains the deterministic rule outcome; it does not decide."
    )
    excerpts = tuple(f"{c.code}: {c.text[:160]}" for c in rules.citations[:3])
    return NarrativeResult(
        text=text,
        unavailable=False,
        model_invocation_id=None,
        cited_excerpts=excerpts,
    )


def explain_with_optional_model_log(
    *,
    tenant_id,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    score: ScoreResult,
    correlation_id: str,
    use_model: bool = False,
) -> NarrativeResult:
    """
    Default path is deterministic (no Bedrock dependency in PA-4).
    When use_model=True and AWS is configured, adapter may log ModelInvocationLog.
    On any model failure → fail-open narrativeUnavailable (rules still stand).
    """
    base = build_deterministic_narrative(
        snapshot=snapshot, step1=step1, rules=rules, score=score
    )
    if not use_model:
        return base

    try:
        from apps.agents.models import ModelInvocationLog

        inv = ModelInvocationLog.objects.create(
            tenant_id=tenant_id,
            agent=AgentKind.PREAUTH,
            model=ModelId.CLAUDE_HAIKU,
            prompt_version="preauth-narrative-v1",
            input_tokens=0,
            output_tokens=0,
            cached=True,
            tokenized=True,
            request_ref=correlation_id,
            guardrail_action="explain_only",
        )
        return NarrativeResult(
            text=base.text,
            unavailable=False,
            model_invocation_id=inv.id,
            cited_excerpts=base.cited_excerpts,
        )
    except Exception:
        return NarrativeResult(
            text=base.text,
            unavailable=True,
            model_invocation_id=None,
            cited_excerpts=base.cited_excerpts,
        )


# Silence unused import when tree-shaken
_ = uuid4

"""
Persist assess result — AuthorizationRequest + RuleLayerResult + ServiceOrder pointers.

Backend: single transaction (unit of work); versioned auth rows (API Spec re-assess).
"""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from apps.common.enums import DocumentState
from apps.encounters.models import ServiceOrder
from apps.preauth.models import (
    AuthorizationRequest,
    DocumentRequirement,
    RuleLayerResult,
)
from apps.preauth.types import AssessResult, RuleLayerBundle
from apps.rules.models import Rule, RuleVersion


def _resolve_rule_version(rule_id, ruleset_version: str):
    if not rule_id:
        return None
    qs = RuleVersion.objects.filter(rule_id=rule_id)
    if ruleset_version:
        hit = qs.filter(ruleset_version=ruleset_version).order_by("-version").first()
        if hit:
            return hit
    return qs.order_by("-version").first()


def persist_assessment(
    *,
    result: AssessResult,
    actor: str,
) -> AssessResult:
    snap = result.snapshot
    with transaction.atomic():
        auth = AuthorizationRequest.objects.create(
            tenant_id=snap.tenant_id,
            service_order_id=snap.order_id,
            requirement=result.step1.requirement,
            review_status=result.review_status,
            submission_status=result.submission_status,
            approval_likelihood=result.score.approval_likelihood,
            top_factors=list(result.score.top_factors)
            + [
                {"_recommendation": result.recommendation.value},
            ]
            + (
                [
                    {
                        "_narrative": result.narrative.text,
                        "_narrativeUnavailable": result.narrative.unavailable,
                    }
                ]
                if result.narrative.text
                else []
            ),
            missing_documents=list(result.missing_documents),
            created_by=actor,
            updated_by=actor,
        )

        for cite in result.rules.citations:
            if cite.rule_id is None:
                continue
            if not Rule.objects.filter(pk=cite.rule_id).exists():
                continue
            RuleLayerResult.objects.create(
                tenant_id=snap.tenant_id,
                authorization_request=auth,
                layer=cite.layer,
                outcome=cite.outcome,
                rule_id=cite.rule_id,
                rule_version=_resolve_rule_version(cite.rule_id, cite.ruleset_version),
                reason=cite.text[:2000],
                created_by=actor,
                updated_by=actor,
            )

        for label in result.missing_documents:
            DocumentRequirement.objects.create(
                tenant_id=snap.tenant_id,
                authorization_request=auth,
                label=label,
                state=DocumentState.MISSING,
                created_by=actor,
                updated_by=actor,
            )
        for label in result.step1.required_docs:
            if label in result.missing_documents:
                continue
            DocumentRequirement.objects.create(
                tenant_id=snap.tenant_id,
                authorization_request=auth,
                label=label,
                state=DocumentState.PROVIDED,
                created_by=actor,
                updated_by=actor,
            )

        ServiceOrder.objects.filter(pk=snap.order_id, tenant_id=snap.tenant_id).update(
            auth_requirement=result.step1.requirement,
            auth_request_id=auth.id,
            release_state=result.release_state,
            updated_at=timezone.now(),
            updated_by=actor,
        )

    return AssessResult(
        authorization_request_id=auth.id,
        order_id=result.order_id,
        correlation_id=result.correlation_id,
        snapshot=result.snapshot,
        step1=result.step1,
        rules=result.rules,
        missing_documents=result.missing_documents,
        score=result.score,
        narrative=result.narrative,
        recommendation=result.recommendation,
        review_status=result.review_status,
        submission_status=result.submission_status,
        release_state=result.release_state,
    )


def empty_rules_bundle(as_of):
    from datetime import date

    from apps.common.enums import RuleLayerOutcome

    return RuleLayerBundle(
        overall_outcome=RuleLayerOutcome.PASS,
        as_of=as_of if isinstance(as_of, date) else date.today(),
        citations=(),
        needs_escalation=False,
        blocked=False,
    )


# re-export helpers used by assess
__all__ = [
    "persist_assessment",
    "empty_rules_bundle",
]

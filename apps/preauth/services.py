"""Preauth helpers: policy lookup, aggregate, SLA, inbox, auth submit/track."""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.claims.models import Claim, ClaimStatusHistory, InboxItem, SlaPolicy
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy
from apps.rules.evaluation import RuleEvaluationResult
from apps.rules.models import Rule

ALLOWED_AUTH_TRANSITIONS = {
    PreAuthRequest.AuthStatus.NOT_SUBMITTED: {
        PreAuthRequest.AuthStatus.PENDING,
    },
    PreAuthRequest.AuthStatus.PENDING: {
        PreAuthRequest.AuthStatus.ACKNOWLEDGED,
        PreAuthRequest.AuthStatus.APPROVED,
        PreAuthRequest.AuthStatus.DENIED,
        PreAuthRequest.AuthStatus.PARTIAL,
    },
    PreAuthRequest.AuthStatus.ACKNOWLEDGED: {
        PreAuthRequest.AuthStatus.APPROVED,
        PreAuthRequest.AuthStatus.DENIED,
        PreAuthRequest.AuthStatus.PARTIAL,
    },
    PreAuthRequest.AuthStatus.APPROVED: set(),
    PreAuthRequest.AuthStatus.DENIED: {
        PreAuthRequest.AuthStatus.PENDING,
    },
    PreAuthRequest.AuthStatus.PARTIAL: {
        PreAuthRequest.AuthStatus.PENDING,
        PreAuthRequest.AuthStatus.APPROVED,
        PreAuthRequest.AuthStatus.DENIED,
    },
}


def _resolve_cpt_policy(payer_id, cpt_code: str) -> str:
    qs = PriorAuthPolicy.objects.filter(is_active=True, cpt_code=cpt_code)
    row = None
    if payer_id is not None:
        row = qs.filter(payer_id=payer_id).first()
    if row is None:
        row = qs.filter(payer__isnull=True).first()
    if row is None:
        return PriorAuthPolicy.PreAuthRequired.REQUIRED
    return row.pre_auth_required


def lookup_prior_auth_requirement(claim) -> str:
    """
    Resolve claim-level pre_auth_required across CPTs.
    Precedence: enable_to_determine > required > conditional > not_required
    (not_required only if every CPT is not_required). Default per missing CPT = required.
    """
    cpts = sorted({ln.cpt_code for ln in claim.lines.all() if ln.cpt_code})
    if not cpts:
        return PriorAuthPolicy.PreAuthRequired.REQUIRED

    payer_id = getattr(claim, "payer_id", None)
    resolved = [_resolve_cpt_policy(payer_id, cpt) for cpt in cpts]

    if any(v == PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE for v in resolved):
        return PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE
    if any(v == PriorAuthPolicy.PreAuthRequired.REQUIRED for v in resolved):
        return PriorAuthPolicy.PreAuthRequired.REQUIRED
    if any(v == PriorAuthPolicy.PreAuthRequired.CONDITIONAL for v in resolved):
        return PriorAuthPolicy.PreAuthRequired.CONDITIONAL
    return PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED


def derive_aggregate_action(
    evaluation: RuleEvaluationResult | None,
    *,
    policy: str | None = None,
) -> str:
    if policy == PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED:
        return PreAuthRequest.AggregateAction.APPROVE
    if policy == PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE:
        return PreAuthRequest.AggregateAction.FLAG
    if evaluation is None:
        return PreAuthRequest.AggregateAction.FLAG

    if any(
        (not i.passed) and i.action == Rule.Action.BLOCK for i in evaluation.evaluated
    ):
        return PreAuthRequest.AggregateAction.BLOCK
    if evaluation.failed or evaluation.missing_documents:
        return PreAuthRequest.AggregateAction.FLAG
    return PreAuthRequest.AggregateAction.APPROVE


def apply_review_sla(claim, *, workflow_step: str = "preauth"):
    qs = SlaPolicy.objects.filter(
        organization_id=claim.organization_id,
        workflow_step=workflow_step,
        is_active=True,
    )
    row = qs.filter(payer_id=claim.payer_id).first() or qs.filter(payer__isnull=True).first()
    if row is not None:
        minutes = row.sla_minutes
    else:
        payer = getattr(claim, "payer", None)
        minutes = int(payer.default_sla_minutes) if payer and payer.default_sla_minutes else 1440
    claim.sla_due_at = timezone.now() + timedelta(minutes=minutes)
    claim.save(update_fields=["sla_due_at", "updated_at"])
    return claim.sla_due_at


def upsert_inbox_item(
    claim,
    *,
    item_type: str,
    tab_key: str,
    title: str,
    subtitle: str = "",
    agent_recommendation: str = "",
    priority: str = "normal",
):
    item, _ = InboxItem.objects.update_or_create(
        claim=claim,
        item_type=item_type,
        status="open",
        defaults={
            "organization_id": claim.organization_id,
            "payer_id": claim.payer_id,
            "title": title,
            "subtitle": subtitle,
            "agent_recommendation": agent_recommendation,
            "priority": priority,
            "sla_due_at": claim.sla_due_at,
            "tab_key": tab_key,
        },
    )
    return item


def upsert_preauth_inbox_item(claim, *, aggregate_action: str):
    return upsert_inbox_item(
        claim,
        item_type="preauth_review",
        tab_key="preauth",
        title=f"Pre-auth review: {claim.claim_number}",
        subtitle=f"aggregate={aggregate_action}",
        agent_recommendation=aggregate_action,
        priority=(
            "high"
            if aggregate_action == PreAuthRequest.AggregateAction.BLOCK
            else "normal"
        ),
    )


def upsert_eligibility_inbox_item(claim):
    apply_review_sla(claim, workflow_step="eligibility")
    return upsert_inbox_item(
        claim,
        item_type="eligibility_review",
        tab_key="eligibility",
        title=f"Eligibility review: {claim.claim_number}",
        subtitle="needs_review",
        agent_recommendation="needs_review",
    )


def close_open_inbox_items(claim, *, item_type: str | None = None):
    qs = InboxItem.objects.filter(claim=claim, status="open")
    if item_type:
        qs = qs.filter(item_type=item_type)
    return qs.update(status="closed", updated_at=timezone.now())


def latest_preauth(claim) -> PreAuthRequest | None:
    return claim.preauth_requests.order_by("-id").first()


@transaction.atomic
def submit_prior_auth(claim, *, preauth: PreAuthRequest | None = None) -> PreAuthRequest:
    """Stub channel: mark pending and assign a synthetic auth_id."""
    preauth = preauth or latest_preauth(claim)
    if preauth is None:
        raise ValueError("No PreAuthRequest on claim; run preauth assessment first.")
    if preauth.auth_status not in (
        PreAuthRequest.AuthStatus.NOT_SUBMITTED,
        PreAuthRequest.AuthStatus.DENIED,
        PreAuthRequest.AuthStatus.PARTIAL,
    ):
        raise ValueError(f"Cannot submit from auth_status={preauth.auth_status}.")

    preauth.auth_status = PreAuthRequest.AuthStatus.PENDING
    preauth.auth_id = preauth.auth_id or f"STUB-AUTH-{claim.id}-{preauth.id}"
    preauth.submission_channel = PreAuthRequest.SubmissionChannel.STUB
    preauth.external_ref = preauth.auth_id
    preauth.save(
        update_fields=[
            "auth_status",
            "auth_id",
            "submission_channel",
            "external_ref",
            "updated_at",
        ]
    )
    if claim.status != Claim.Status.PREAUTH_PENDING:
        old = claim.status
        claim.status = Claim.Status.PREAUTH_PENDING
        claim.save(update_fields=["status", "updated_at"])
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            reason="Prior auth submitted (stub)",
            source="agent",
        )
    return preauth


@transaction.atomic
def apply_auth_status_update(
    preauth: PreAuthRequest,
    *,
    auth_status: str,
    auth_id: str | None = None,
    auth_effective_from=None,
    auth_effective_to=None,
    authorized_units: Decimal | None = None,
    profile=None,
) -> PreAuthRequest:
    current = preauth.auth_status
    allowed = ALLOWED_AUTH_TRANSITIONS.get(current, set())
    if auth_status == current:
        return preauth
    if auth_status not in PreAuthRequest.AuthStatus.values:
        raise ValueError(f"Invalid auth_status={auth_status}.")
    if auth_status not in allowed:
        raise ValueError(f"Illegal transition {current} → {auth_status}.")

    preauth.auth_status = auth_status
    if auth_id is not None:
        preauth.auth_id = auth_id
        preauth.external_ref = auth_id
    if auth_effective_from is not None:
        preauth.auth_effective_from = auth_effective_from
    if auth_effective_to is not None:
        preauth.auth_effective_to = auth_effective_to
    if authorized_units is not None:
        preauth.authorized_units = authorized_units
    if not preauth.submission_channel:
        preauth.submission_channel = PreAuthRequest.SubmissionChannel.MANUAL
    preauth.save(
        update_fields=[
            "auth_status",
            "auth_id",
            "external_ref",
            "auth_effective_from",
            "auth_effective_to",
            "authorized_units",
            "submission_channel",
            "updated_at",
        ]
    )

    claim = preauth.claim
    old = claim.status
    if auth_status == PreAuthRequest.AuthStatus.APPROVED:
        claim.status = Claim.Status.PREAUTH_DONE
        claim.save(update_fields=["status", "updated_at"])
        close_open_inbox_items(claim, item_type="preauth_review")
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason=f"Prior auth approved ({preauth.auth_id})",
            source="agent",
        )
    elif auth_status in (
        PreAuthRequest.AuthStatus.DENIED,
        PreAuthRequest.AuthStatus.PARTIAL,
    ):
        claim.status = Claim.Status.PENDING_HUMAN_REVIEW
        claim.save(update_fields=["status", "updated_at"])
        apply_review_sla(claim)
        upsert_preauth_inbox_item(
            claim,
            aggregate_action=PreAuthRequest.AggregateAction.FLAG,
        )
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason=f"Prior auth {auth_status}",
            source="agent",
        )
    return preauth

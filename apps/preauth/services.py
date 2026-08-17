"""Preauth services — assess + HITL + submit façades (PA-0…PA-9)."""

from __future__ import annotations

from uuid import UUID

from apps.claims.models import Claim
from apps.common.enums import AuthRequirement, PriorAuthRequirement
from apps.preauth.hitl import HitlCommand, apply_hitl
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy
from apps.preauth.pipeline import OrderNotFound, PreAuthAssessService, assess_order
from apps.preauth.step1_discovery import discover_requirement
from apps.preauth.submit import SubmitCommand, submit_authorization
from apps.preauth.types import ClinicalSnapshot


def close_open_inbox_items(claim, item_type: str = "") -> int:
    """No-op: InboxItem deleted."""
    return 0


def upsert_preauth_inbox_item(claim, **kwargs):
    """No-op: InboxItem deleted."""
    return None


def apply_review_sla(claim, **kwargs):
    """No-op: SlaPolicy deleted — use events.sla_status on order assess."""
    return claim


def lookup_prior_auth_requirement(claim) -> str:
    """
    Legacy claim-scoped helper. Prefer order-scoped discover_requirement.
    Still payer-aware when claim.payer is set; missing policy → UnableToDetermine.
    """
    codes = list(claim.service_lines.values_list("code_id", flat=True)[:20])
    if not codes:
        return AuthRequirement.UNABLE_TO_DETERMINE
    payer_code = None
    if getattr(claim, "payer_id", None):
        payer_code = getattr(claim.payer, "payer_code", None)
    qs = PriorAuthPolicy.objects.filter(
        service_code__in=codes, deleted_at__isnull=True
    )
    row = None
    if payer_code:
        row = qs.filter(payer__iexact=payer_code).first()
    if row is None:
        from django.db.models import Q

        row = qs.filter(Q(payer__isnull=True) | Q(payer="")).first()
    if row is None:
        return AuthRequirement.UNABLE_TO_DETERMINE
    mapping = {
        PriorAuthRequirement.REQUIRED: AuthRequirement.REQUIRED,
        PriorAuthRequirement.NOT_REQUIRED: AuthRequirement.NOT_REQUIRED,
        PriorAuthRequirement.CONDITIONAL: AuthRequirement.CONDITIONAL,
        PriorAuthRequirement.UNABLE_TO_DETERMINE: AuthRequirement.UNABLE_TO_DETERMINE,
    }
    return mapping.get(row.requirement, AuthRequirement.UNABLE_TO_DETERMINE)


def derive_aggregate_action(requirement: str) -> str:
    return requirement


def submit_prior_auth(claim, **kwargs):
    """
    Legacy claim entry — prefer order-scoped submit_authorization.
    If kwargs contain order_id/tenant_id, routes to PA-6/7 path.
    """
    order_id = kwargs.get("order_id")
    tenant_id = kwargs.get("tenant_id")
    if order_id and tenant_id:
        return submit_authorization(
            SubmitCommand(
                tenant_id=tenant_id,
                order_id=order_id,
                actor=str(kwargs.get("actor") or "system"),
                correlation_id=str(kwargs.get("correlation_id") or ""),
                idempotency_key=str(kwargs.get("idempotency_key") or ""),
                disposition=str(kwargs.get("disposition") or "PRODUCTION"),
            )
        )
    raise NotImplementedError(
        "submit_prior_auth requires order_id + tenant_id (WP-173 order-scoped)"
    )


def apply_auth_status_update(preauth: PreAuthRequest, **kwargs):
    """Legacy — prefer apply_hitl on ServiceOrder authorization."""
    action = str(kwargs.get("action") or "")
    order_id = kwargs.get("order_id") or getattr(preauth, "service_order_id", None)
    tenant_id = kwargs.get("tenant_id") or getattr(preauth, "tenant_id", None)
    if not order_id or not tenant_id:
        raise NotImplementedError("apply_auth_status_update needs order_id + tenant_id")
    return apply_hitl(
        HitlCommand(
            tenant_id=tenant_id,
            order_id=order_id,
            actor=str(kwargs.get("actor") or "system"),
            correlation_id=str(kwargs.get("correlation_id") or ""),
            action=action,
            note=str(kwargs.get("note") or ""),
            override_recommendation=kwargs.get("override_recommendation"),
        )
    )


__all__ = [
    "assess_order",
    "PreAuthAssessService",
    "OrderNotFound",
    "discover_requirement",
    "ClinicalSnapshot",
    "lookup_prior_auth_requirement",
    "submit_prior_auth",
    "apply_auth_status_update",
    "apply_hitl",
    "submit_authorization",
    "HitlCommand",
    "SubmitCommand",
    "Claim",
    "UUID",
]

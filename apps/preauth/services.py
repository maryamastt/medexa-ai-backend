"""Preauth helpers stub — InboxItem/SlaPolicy/AgentRun removed."""

from __future__ import annotations

from apps.claims.models import Claim
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy


def close_open_inbox_items(claim, item_type: str = "") -> int:
    """No-op: InboxItem deleted."""
    return 0


def upsert_preauth_inbox_item(claim, **kwargs):
    """No-op: InboxItem deleted."""
    return None


def apply_review_sla(claim, **kwargs):
    """No-op: SlaPolicy deleted."""
    return claim


def lookup_prior_auth_requirement(claim) -> str:
    from apps.common.enums import PriorAuthRequirement

    codes = list(claim.service_lines.values_list("code", flat=True)[:20])
    if not codes:
        return PriorAuthRequirement.UNABLE_TO_DETERMINE
    qs = PriorAuthPolicy.objects.filter(service_code__in=codes, deleted_at__isnull=True)
    row = qs.first()
    return row.requirement if row else PriorAuthRequirement.REQUIRED


def derive_aggregate_action(requirement: str) -> str:
    return requirement


def submit_prior_auth(claim, **kwargs):
    raise NotImplementedError("submit_prior_auth not wired to new AuthorizationRequest yet")


def apply_auth_status_update(preauth: PreAuthRequest, **kwargs):
    raise NotImplementedError("apply_auth_status_update not wired yet")

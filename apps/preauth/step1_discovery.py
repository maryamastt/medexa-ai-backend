"""WP-62 — Authorization requirement determination (Step 1). Pure policy table."""

from __future__ import annotations

from uuid import UUID

from django.db.models import Q

from apps.common.enums import AuthRequirement, PriorAuthRequirement
from apps.preauth.models import PriorAuthPolicy
from apps.preauth.types import ClinicalSnapshot, Step1Result

# Map static policy enum → runtime AuthRequirement (ManualVerification is runtime-only)
_POLICY_TO_AUTH = {
    PriorAuthRequirement.REQUIRED: AuthRequirement.REQUIRED,
    PriorAuthRequirement.NOT_REQUIRED: AuthRequirement.NOT_REQUIRED,
    PriorAuthRequirement.CONDITIONAL: AuthRequirement.CONDITIONAL,
    PriorAuthRequirement.UNABLE_TO_DETERMINE: AuthRequirement.UNABLE_TO_DETERMINE,
}


def discover_requirement(snapshot: ClinicalSnapshot) -> Step1Result:
    """
    Payer-aware lookup. Precedence: exact payer+code → default (null payer)+code.
    Missing row → UnableToDetermine (WP-173: never invent Required or NotRequired).
    """
    if not snapshot.service_code:
        return Step1Result(
            requirement=AuthRequirement.UNABLE_TO_DETERMINE,
            policy_id=None,
            policy_ref=None,
            required_docs=(),
            condition=None,
            reason="No service_code on order — cannot read prior_auth_policy",
        )

    qs = PriorAuthPolicy.objects.filter(
        service_code=snapshot.service_code,
        deleted_at__isnull=True,
    )
    row = None
    if snapshot.payer_code:
        row = qs.filter(payer__iexact=snapshot.payer_code).first()
    if row is None:
        # Global / default policy row (payer NULL or empty)
        row = qs.filter(Q(payer__isnull=True) | Q(payer="")).first()

    if row is None:
        return Step1Result(
            requirement=AuthRequirement.UNABLE_TO_DETERMINE,
            policy_id=None,
            policy_ref=None,
            required_docs=(),
            condition=None,
            reason=(
                f"No prior_auth_policy for payer={snapshot.payer_code!r} "
                f"code={snapshot.service_code!r}"
            ),
        )

    requirement = _POLICY_TO_AUTH.get(
        row.requirement, AuthRequirement.UNABLE_TO_DETERMINE
    )
    docs = tuple(str(d) for d in (row.required_docs or []) if d)
    return Step1Result(
        requirement=requirement,
        policy_id=row.id if isinstance(row.id, UUID) else UUID(str(row.id)),
        policy_ref=row.policy_ref,
        required_docs=docs,
        condition=row.condition,
        reason=f"prior_auth_policy {row.policy_ref}",
    )

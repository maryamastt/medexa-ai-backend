"""
Thin case status helper for the 5-axis Case model.

Old single-FSM Claim.Status graph is gone — this records CaseStatusHistory
and updates the requested axis field without enforcing the legacy transition map.
"""

from __future__ import annotations

from django.db import transaction

from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Case, CaseStatusHistory, Claim
from apps.claims.services.submission_stage import ensure_claim_submission_for_stage
from apps.common.enums import BillingStatus, CaseStatus, CaseStatusField

# Kept for callers that still import the graph; empty = allow any target.
ALLOWED_TRANSITIONS: dict[str, set[str]] = {}


class ClaimStatusService:
    def allowed_targets(self, from_status: str) -> set[str]:
        return ALLOWED_TRANSITIONS.get(from_status, set())

    @transaction.atomic
    def transition(
        self,
        claim: Claim | Case,
        *,
        to_status: str,
        actor=None,
        reason: str = "",
        source: str = "api",
        field: str = "status",
        reason_category: str | None = None,
    ):
        # `status` is a Case column but not in CaseStatusField; history uses workflow_step
        # as the closest ledger axis when callers pass field="status".
        attr_for_axis = {
            CaseStatusField.REVIEW_STATUS: "review_status",
            CaseStatusField.SUBMISSION_STATUS: "submission_status",
            CaseStatusField.DECISION_STATUS: "decision_status",
            CaseStatusField.BILLING_STATUS: "billing_status",
            CaseStatusField.PAYMENT_STATUS: "payment_status",
            CaseStatusField.WORKFLOW_STEP: "workflow_step",
        }

        if field == "status":
            attr = "status"
            axis = CaseStatusField.WORKFLOW_STEP
        elif field in attr_for_axis:
            attr = attr_for_axis[field]
            axis = field
        elif field in CaseStatusField.values:
            attr = field
            axis = field
        else:
            raise InvalidClaimTransition(
                f"Unknown status field '{field}'",
                code="unknown_field",
            )

        if not hasattr(claim, attr):
            raise InvalidClaimTransition(
                f"Case has no field '{attr}'",
                code="unknown_field",
            )

        from_value = getattr(claim, attr)
        if from_value == to_status:
            return claim

        setattr(claim, attr, to_status)
        claim.save(update_fields=[attr, "updated_at"])

        actor_label = ""
        if actor is not None:
            actor_label = getattr(actor, "email", None) or str(getattr(actor, "pk", actor))

        # reason_category is a WP-66 resolution_category key (§3.3.10) — NULL for
        # ordinary transitions; only Override/Divergence flows pass a real one.
        CaseStatusHistory.objects.create(
            tenant_id=claim.tenant_id,
            case=claim,
            field_changed=axis,
            from_value=str(from_value) if from_value is not None else None,
            to_value=to_status,
            actor=actor_label or source,
            reason_category_id=reason_category,
            reason_notes=reason or "",
        )

        # Claim Submission Agent: materialize claim_submission when the case
        # reaches ClaimReady (reviewer-approved + ready to scrub/submit).
        if attr == "billing_status" and to_status == BillingStatus.CLAIM_READY:
            ensure_claim_submission_for_stage(claim, actor=actor)
        elif attr == "status" and to_status == CaseStatus.APPROVED:
            if claim.billing_status == BillingStatus.CLAIM_READY:
                ensure_claim_submission_for_stage(claim, actor=actor)

        return claim


claim_status_service = ClaimStatusService()

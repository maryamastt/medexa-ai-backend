"""
ALP-71 — Claim status finite-state machine.

Views/models must NOT assign claim.status directly for workflow moves.
All transitions go through ClaimStatusService.transition(...).
"""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from apps.audit.models import AuditEvent
from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Claim, ClaimStatusHistory

# Directed graph: from_status -> allowed next statuses (ALP-71)
ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    Claim.Status.READY_FOR_ELIGIBILITY: {
        Claim.Status.ELIGIBILITY_PENDING,
        Claim.Status.ELIGIBILITY_FAILED,
    },
    Claim.Status.ELIGIBILITY_PENDING: {
        Claim.Status.READY_FOR_PREAUTH,
        Claim.Status.ELIGIBILITY_DONE,
        Claim.Status.ELIGIBILITY_FAILED,
        Claim.Status.PENDING_HUMAN_REVIEW,
    },
    Claim.Status.ELIGIBILITY_FAILED: {
        Claim.Status.READY_FOR_ELIGIBILITY,
        Claim.Status.PENDING_HUMAN_REVIEW,
        Claim.Status.ESCALATED,
    },
    Claim.Status.ELIGIBILITY_DONE: {
        Claim.Status.READY_FOR_PREAUTH,
        Claim.Status.PREAUTH_PENDING,
        Claim.Status.PREAUTH_DONE,
        Claim.Status.PENDING_HUMAN_REVIEW,
    },
    Claim.Status.READY_FOR_PREAUTH: {
        Claim.Status.PENDING_HUMAN_REVIEW,
        Claim.Status.PREAUTH_PENDING,
        Claim.Status.PREAUTH_DONE,
        Claim.Status.APPROVED,
        Claim.Status.ESCALATED,
    },
    Claim.Status.PREAUTH_PENDING: {
        Claim.Status.PREAUTH_DONE,
        Claim.Status.PENDING_HUMAN_REVIEW,
        Claim.Status.APPROVED,
        Claim.Status.ESCALATED,
    },
    Claim.Status.PREAUTH_DONE: {
        Claim.Status.APPROVED,
        Claim.Status.SUBMITTED,
        Claim.Status.PREAUTH_PENDING,
        Claim.Status.PENDING_HUMAN_REVIEW,
    },
    Claim.Status.PENDING_HUMAN_REVIEW: {
        Claim.Status.APPROVED,
        Claim.Status.PREAUTH_DONE,
        Claim.Status.PREAUTH_PENDING,
        Claim.Status.OVERRIDDEN,
        Claim.Status.UNDER_REVIEW,
        Claim.Status.ESCALATED,
        Claim.Status.READY_FOR_PREAUTH,
    },
    Claim.Status.UNDER_REVIEW: {
        Claim.Status.APPROVED,
        Claim.Status.ESCALATED,
        Claim.Status.PENDING_HUMAN_REVIEW,
        Claim.Status.OVERRIDDEN,
    },
    Claim.Status.APPROVED: {
        Claim.Status.SUBMITTED,
    },
    Claim.Status.OVERRIDDEN: {
        Claim.Status.SUBMITTED,
        Claim.Status.PENDING_HUMAN_REVIEW,
    },
    Claim.Status.ESCALATED: {
        Claim.Status.PENDING_HUMAN_REVIEW,
        Claim.Status.APPROVED,
    },
    Claim.Status.SUBMITTED: {
        Claim.Status.SUBMISSION_FAILED,
        Claim.Status.ADJUDICATED,
    },
    Claim.Status.SUBMISSION_FAILED: {
        Claim.Status.SUBMITTED,
        Claim.Status.ESCALATED,
    },
    Claim.Status.ADJUDICATED: {
        Claim.Status.RECONCILED,
        Claim.Status.UNDERPAID,
        Claim.Status.APPEAL_SUBMITTED,
    },
    Claim.Status.UNDERPAID: {
        Claim.Status.APPEAL_SUBMITTED,
        Claim.Status.RECONCILED,
    },
    Claim.Status.APPEAL_SUBMITTED: {
        Claim.Status.APPEAL_WON,
        Claim.Status.APPEAL_LOST,
    },
    Claim.Status.RECONCILED: set(),
    Claim.Status.APPEAL_WON: set(),
    Claim.Status.APPEAL_LOST: set(),
}

STATUS_TO_PIPELINE: dict[str, str] = {
    Claim.Status.READY_FOR_ELIGIBILITY: Claim.PipelineStage.AI_AGENT,
    Claim.Status.ELIGIBILITY_PENDING: Claim.PipelineStage.AI_AGENT,
    Claim.Status.ELIGIBILITY_FAILED: Claim.PipelineStage.HUMAN_REVIEW,
    Claim.Status.ELIGIBILITY_DONE: Claim.PipelineStage.AI_AGENT,
    Claim.Status.READY_FOR_PREAUTH: Claim.PipelineStage.AI_AGENT,
    Claim.Status.PREAUTH_PENDING: Claim.PipelineStage.AI_AGENT,
    Claim.Status.PREAUTH_DONE: Claim.PipelineStage.AI_AGENT,
    Claim.Status.PENDING_HUMAN_REVIEW: Claim.PipelineStage.HUMAN_REVIEW,
    Claim.Status.UNDER_REVIEW: Claim.PipelineStage.HUMAN_REVIEW,
    Claim.Status.APPROVED: Claim.PipelineStage.SUBMISSION,
    Claim.Status.OVERRIDDEN: Claim.PipelineStage.SUBMISSION,
    Claim.Status.ESCALATED: Claim.PipelineStage.HUMAN_REVIEW,
    Claim.Status.SUBMITTED: Claim.PipelineStage.SUBMISSION,
    Claim.Status.SUBMISSION_FAILED: Claim.PipelineStage.SUBMISSION,
    Claim.Status.ADJUDICATED: Claim.PipelineStage.PAYER,
    Claim.Status.UNDERPAID: Claim.PipelineStage.PAYER,
    Claim.Status.RECONCILED: Claim.PipelineStage.SETTLED,
    Claim.Status.APPEAL_SUBMITTED: Claim.PipelineStage.PAYER,
    Claim.Status.APPEAL_WON: Claim.PipelineStage.SETTLED,
    Claim.Status.APPEAL_LOST: Claim.PipelineStage.SETTLED,
}

STATUS_TO_AGENT_STAGE: dict[str, str] = {
    Claim.Status.READY_FOR_ELIGIBILITY: "eligibility",
    Claim.Status.ELIGIBILITY_PENDING: "eligibility",
    Claim.Status.ELIGIBILITY_FAILED: "eligibility",
    Claim.Status.ELIGIBILITY_DONE: "eligibility",
    Claim.Status.READY_FOR_PREAUTH: "preauth",
    Claim.Status.PREAUTH_PENDING: "preauth",
    Claim.Status.PREAUTH_DONE: "preauth",
    Claim.Status.PENDING_HUMAN_REVIEW: "human_review",
    Claim.Status.UNDER_REVIEW: "human_review",
    Claim.Status.APPROVED: "submission",
    Claim.Status.OVERRIDDEN: "submission",
    Claim.Status.ESCALATED: "human_review",
    Claim.Status.SUBMITTED: "submission",
    Claim.Status.SUBMISSION_FAILED: "submission",
    Claim.Status.ADJUDICATED: "reconciliation",
    Claim.Status.UNDERPAID: "reconciliation",
    Claim.Status.RECONCILED: "settled",
    Claim.Status.APPEAL_SUBMITTED: "denial_appeal",
    Claim.Status.APPEAL_WON: "settled",
    Claim.Status.APPEAL_LOST: "settled",
}

JOURNEY_PERCENT: dict[str, int] = {
    Claim.Status.READY_FOR_ELIGIBILITY: 10,
    Claim.Status.ELIGIBILITY_PENDING: 20,
    Claim.Status.ELIGIBILITY_FAILED: 25,
    Claim.Status.ELIGIBILITY_DONE: 30,
    Claim.Status.READY_FOR_PREAUTH: 35,
    Claim.Status.PREAUTH_PENDING: 40,
    Claim.Status.PREAUTH_DONE: 45,
    Claim.Status.PENDING_HUMAN_REVIEW: 50,
    Claim.Status.UNDER_REVIEW: 52,
    Claim.Status.APPROVED: 60,
    Claim.Status.OVERRIDDEN: 60,
    Claim.Status.ESCALATED: 55,
    Claim.Status.SUBMITTED: 75,
    Claim.Status.SUBMISSION_FAILED: 70,
    Claim.Status.ADJUDICATED: 85,
    Claim.Status.UNDERPAID: 88,
    Claim.Status.APPEAL_SUBMITTED: 90,
    Claim.Status.RECONCILED: 100,
    Claim.Status.APPEAL_WON: 100,
    Claim.Status.APPEAL_LOST: 100,
}


class ClaimStatusService:
    """Finite-state machine + audit for claim.status."""

    def can_transition(self, from_status: str, to_status: str) -> bool:
        return to_status in ALLOWED_TRANSITIONS.get(from_status, set())

    def allowed_targets(self, from_status: str) -> set[str]:
        return set(ALLOWED_TRANSITIONS.get(from_status, set()))

    @transaction.atomic
    def transition(
        self,
        claim: Claim,
        *,
        to_status: str,
        actor=None,
        reason: str = "",
        source: str = "system",
    ) -> Claim:
        if to_status not in Claim.Status.values:
            raise InvalidClaimTransition(f"Unknown status '{to_status}'.")

        from_status = claim.status
        if from_status == to_status:
            return claim

        if not self.can_transition(from_status, to_status):
            allowed = sorted(self.allowed_targets(from_status))
            raise InvalidClaimTransition(
                f"Cannot transition claim {claim.claim_number} "
                f"from '{from_status}' to '{to_status}'. "
                f"Allowed: {allowed or '∅ (terminal)'}."
            )

        from_stage = claim.pipeline_stage
        to_stage = STATUS_TO_PIPELINE.get(to_status, claim.pipeline_stage)
        claim.status = to_status
        claim.pipeline_stage = to_stage
        claim.agent_stage = STATUS_TO_AGENT_STAGE.get(to_status, claim.agent_stage)
        claim.journey_percent = JOURNEY_PERCENT.get(to_status, claim.journey_percent)
        claim.updated_at = timezone.now()
        claim.save(
            update_fields=[
                "status",
                "pipeline_stage",
                "agent_stage",
                "journey_percent",
                "updated_at",
            ]
        )

        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=from_status,
            to_status=to_status,
            from_stage=from_stage,
            to_stage=to_stage,
            changed_by=actor if getattr(actor, "is_authenticated", True) and actor else None,
            reason=reason,
            source=source,
        )

        AuditEvent.objects.create(
            organization=claim.organization,
            actor=actor if getattr(actor, "pk", None) else None,
            actor_type="user" if getattr(actor, "pk", None) else "system",
            action="claim.status_transition",
            entity_type="Claim",
            entity_id=str(claim.pk),
            claim_id=claim.claim_number,
            payload={
                "from": from_status,
                "to": to_status,
                "reason": reason,
                "source": source,
            },
        )
        return claim


claim_status_service = ClaimStatusService()

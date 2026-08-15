"""
Pre-Auth status axes FSM helpers — LLD §3.3.6.

Three independent axes (never collapsed):
  review_status × submission_status × payer_decision

CS: explicit state transitions beat boolean soup; illegal transitions raise.
"""

from __future__ import annotations

from apps.common.enums import (
    AuthRequirement,
    OrderReleaseState,
    ReviewStatus,
    RuleLayerOutcome,
    SubmissionStatus,
)
from apps.preauth.types import Recommendation, RuleLayerBundle, Step1Result


class IllegalTransition(ValueError):
    pass


def initial_review_status(step1: Step1Result) -> str:
    if step1.requirement == AuthRequirement.NOT_REQUIRED:
        return ReviewStatus.NOT_REQUIRED
    return ReviewStatus.PENDING


def initial_submission_status(step1: Step1Result, recommendation: Recommendation) -> str:
    if step1.requirement == AuthRequirement.NOT_REQUIRED:
        return SubmissionStatus.NOT_READY
    if recommendation == Recommendation.READY:
        return SubmissionStatus.READY
    return SubmissionStatus.NOT_READY


def release_state_after_step1(step1: Step1Result) -> str:
    """
    WP-173: only NotRequired releases the service order on Step 1.
    Everything else stays Blocked until HITL / payer decision.
    """
    if step1.requirement == AuthRequirement.NOT_REQUIRED:
        return OrderReleaseState.RELEASED
    return OrderReleaseState.BLOCKED


def compose_recommendation(
    *,
    step1: Step1Result,
    rules: RuleLayerBundle,
    missing_documents: list[str] | tuple[str, ...],
) -> Recommendation:
    """
    Deterministic compose — agentic planner output constrained to enum.
    Rules decide blockers; missing docs → MissingInfo; escalate flag → Escalate.
    """
    if step1.requirement == AuthRequirement.NOT_REQUIRED:
        return Recommendation.NOT_REQUIRED

    if step1.requirement in {
        AuthRequirement.UNABLE_TO_DETERMINE,
        AuthRequirement.MANUAL_VERIFICATION,
    }:
        return Recommendation.ESCALATE

    if rules.needs_escalation:
        return Recommendation.ESCALATE

    if rules.blocked or rules.overall_outcome == RuleLayerOutcome.FAIL:
        return Recommendation.BLOCKED

    if missing_documents:
        return Recommendation.MISSING_INFO

    if rules.overall_outcome == RuleLayerOutcome.WARNING:
        return Recommendation.PARTIAL

    if step1.requirement == AuthRequirement.CONDITIONAL:
        return Recommendation.PARTIAL

    return Recommendation.READY


def assert_hitl_may_accept(*, review_status: str) -> None:
    if review_status not in {ReviewStatus.PENDING, ReviewStatus.ESCALATED}:
        raise IllegalTransition(
            f"Cannot accept review when review_status={review_status!r}"
        )


def assert_may_submit(*, review_status: str, submission_status: str) -> None:
    """
    Approval ≠ transmit (API Spec §5.6).
    Accepted = human agreed with agent; Changed = human overrode then locked.
    """
    if review_status not in {ReviewStatus.ACCEPTED, ReviewStatus.CHANGED}:
        raise IllegalTransition(
            "Submit requires review_status=Accepted|Changed (HITL first)"
        )
    if submission_status != SubmissionStatus.READY:
        raise IllegalTransition(
            f"Cannot submit from submission_status={submission_status!r} "
            "(need Ready — resolve missing docs first)"
        )

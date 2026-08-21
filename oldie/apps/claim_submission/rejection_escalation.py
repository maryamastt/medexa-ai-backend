"""
Repeated technical rejection handling (WP-77/WP-78 correction loop).

Stays in Group H until the threshold — then escalates Case.review_status for
human reviewer attention. Does NOT route to Denials (Group J); payer
adjudication denials enter through Reconciliation → route_to_appeal.
"""
from __future__ import annotations

from django.conf import settings

from apps.claims.models import Case
from apps.claims.services.status import claim_status_service
from apps.claim_submission.models import ClaimSubmission
from apps.common.enums import (
    ClaimSubmissionStatus,
    CaseStatusField,
    ResubmissionStatus,
    ReviewStatus,
)
from apps.claim_submission.events import EVENT_CLAIM_REJECTION_ESCALATED, emit


def repeated_rejection_threshold() -> int:
    return int(getattr(settings, "CLAIM_SUBMISSION_REJECTION_ESCALATION_THRESHOLD", 2))


def count_technical_rejections(case: Case) -> int:
    """Count Failed-Upload outcomes on the original submission + resubmissions."""
    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case)
        .order_by("-created_at")
        .first()
    )
    if submission is None:
        return 0

    count = 0
    if submission.status == ClaimSubmissionStatus.REJECTED:
        count += 1
    count += submission.resubmissions.filter(status=ResubmissionStatus.REJECTED).count()
    return count


def maybe_escalate_repeated_rejection(case: Case, *, actor=None) -> bool:
    """Escalate to reviewer after repeated technical rejections.

    Returns True if review_status was moved to Escalated.
    """
    rejections = count_technical_rejections(case)
    threshold = repeated_rejection_threshold()
    if rejections < threshold:
        return False

    if case.review_status == ReviewStatus.ESCALATED:
        return False

    claim_status_service.transition(
        case,
        to_status=ReviewStatus.ESCALATED,
        field=CaseStatusField.REVIEW_STATUS,
        actor=actor,
        reason=(
            f"Repeated DHPO technical rejection ({rejections} >= {threshold}) — "
            "reviewer escalation required."
        ),
    )
    emit(
        EVENT_CLAIM_REJECTION_ESCALATED,
        tenant_id=case.tenant_id,
        correlation_id=str(case.id),
        payload={
            "caseId": str(case.id),
            "caseRef": case.case_ref,
            "rejectionCount": rejections,
            "threshold": threshold,
        },
    )
    case.refresh_from_db()
    return True

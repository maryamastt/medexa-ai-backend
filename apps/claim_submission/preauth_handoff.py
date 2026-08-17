"""
Pre-Auth → Claim Submission handoff (Group H entry).

Does NOT modify apps/preauth — consumes the existing `preauth.reviewed`
domain event shape (apps/preauth/events.py) or exposes a direct resume
function for orchestrators/tests.
"""
from __future__ import annotations

from uuid import UUID

from django.db import transaction

from apps.claims.models import Case
from apps.claims.services.status import claim_status_service
from apps.claims.services.submission_stage import ensure_claim_submission_for_stage
from apps.common.enums import BillingStatus, CaseStatus, CaseStatusField, ReviewStatus, SubmissionStatus
from apps.claim_submission.case_sync import new_correlation_id
from apps.claim_submission.events import EVENT_CLAIM_SUBMISSION_READY, emit


def resume_after_preauth_review(
    case: Case,
    *,
    actor=None,
    correlation_id: str | None = None,
) -> Case:
    """Move an approved pre-auth case into Claim Submission-ready state.

    Sets:
      - review_status = Accepted
      - submission_status = Ready
      - status = Approved  (WP-71 gate)
      - billing_status = ClaimReady  (triggers assembly via ClaimStatusService)

    Does not modify AuthorizationRequest rows — that remains Pre-Auth scope.
    """
    correlation_id = correlation_id or new_correlation_id()

    claim_status_service.transition(
        case,
        to_status=ReviewStatus.ACCEPTED,
        field=CaseStatusField.REVIEW_STATUS,
        actor=actor,
        reason="Pre-auth reviewer approved — claim submission may proceed.",
    )
    claim_status_service.transition(
        case,
        to_status=SubmissionStatus.READY,
        field=CaseStatusField.SUBMISSION_STATUS,
        actor=actor,
        reason="Case ready for claim assembly and submission.",
    )
    claim_status_service.transition(
        case,
        to_status=CaseStatus.APPROVED,
        field="status",
        actor=actor,
        reason="Reviewer approved case for claim submission (WP-71).",
    )
    claim_status_service.transition(
        case,
        to_status=BillingStatus.CLAIM_READY,
        field=CaseStatusField.BILLING_STATUS,
        actor=actor,
        reason="Billing ready — materialise claim_submission work item.",
    )
    # Belt-and-braces if billing was already ClaimReady before status flip.
    ensure_claim_submission_for_stage(case, actor=actor)

    emit(
        EVENT_CLAIM_SUBMISSION_READY,
        tenant_id=case.tenant_id,
        correlation_id=correlation_id,
        payload={"caseId": str(case.id), "caseRef": case.case_ref},
    )
    case.refresh_from_db()
    return case


def _case_for_preauth_order(*, tenant_id: UUID, order_id: UUID) -> Case | None:
    from apps.encounters.models import ServiceOrder

    order = (
        ServiceOrder.objects.filter(tenant_id=tenant_id, id=order_id)
        .select_related("visit")
        .first()
    )
    if order is None:
        return None
    return (
        Case.objects.filter(tenant_id=tenant_id, visit_id=order.visit_id)
        .order_by("-created_at")
        .first()
    )


@transaction.atomic
def handle_preauth_domain_event(event: dict) -> Case | None:
    """Consume a `preauth.reviewed` EventBridge/SQS payload (mocked locally).

    Expected keys: type, tenantId, correlationId, payload{orderId, action, ...}
    """
    if event.get("type") != "preauth.reviewed":
        return None

    payload = event.get("payload") or {}
    action = (payload.get("action") or "").lower()
    if action not in {"accept", "override"}:
        return None

    tenant_id = UUID(str(event["tenantId"]))
    order_id = UUID(str(payload["orderId"]))
    case = _case_for_preauth_order(tenant_id=tenant_id, order_id=order_id)
    if case is None:
        return None

    return resume_after_preauth_review(
        case,
        correlation_id=str(event.get("correlationId") or new_correlation_id()),
    )

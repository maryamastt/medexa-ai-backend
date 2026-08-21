"""
EventBridge + SQS / status-poll workers for Group H inbound outcomes.

Mocked locally via Celery eager mode in tests; swap the transport poll for
real EDCH GetNewTransactions/DownloadTransaction when Group E lands.
"""
from __future__ import annotations

from celery import shared_task

from apps.claims.models import Case
from apps.common.tenancy import set_tenant_context


@shared_task(name="claim_submission.handle_preauth_reviewed")
def handle_preauth_reviewed_task(event: dict) -> str | None:
    """SQS consumer for `preauth.reviewed` → resume Claim Submission."""
    from apps.claim_submission.preauth_handoff import handle_preauth_domain_event

    case = handle_preauth_domain_event(event)
    return str(case.id) if case is not None else None


@shared_task(name="claim_submission.poll_submission_outcome")
def poll_submission_outcome_task(case_id: str, tenant_id: str, *, prefer: str = "ack") -> str:
    """Poll DHPO for acknowledgement or rejection (mock until EDCH live).

    `prefer` is a test/dev hint — real adapter branches on DHPO payload.
    """
    from apps.claim_submission.services import capture_acknowledgement, capture_rejection

    set_tenant_context(tenant_id)
    case = Case.objects.select_related("tenant").get(pk=case_id, tenant_id=tenant_id)

    if prefer == "reject":
        capture_rejection(case)
        return "rejected"

    capture_acknowledgement(case)
    return "acknowledged"


def enqueue_outcome_poll(case: Case, *, prefer: str = "ack") -> None:
    """Schedule inbound outcome capture after transmit (EventBridge → SQS mock)."""
    poll_submission_outcome_task.delay(str(case.id), str(case.tenant_id), prefer=prefer)

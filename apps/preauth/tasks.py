from celery import shared_task
from django.utils import timezone

from apps.claims.models import InboxItem
from apps.preauth.models import PreAuthRequest
from apps.preauth.services import apply_auth_status_update


@shared_task(name="preauth.run_async")
def run_preauth_async(claim_id: int):
    return {"claim_id": claim_id, "status": "stub"}


@shared_task(name="preauth.poll_auth_status")
def poll_auth_status(preauth_id: int):
    """Stub poller: pending → acknowledged once. Real EDI/portal replaces this."""
    try:
        preauth = PreAuthRequest.objects.select_related("claim").get(pk=preauth_id)
    except PreAuthRequest.DoesNotExist:
        return {"preauth_id": preauth_id, "status": "missing"}
    if preauth.auth_status != PreAuthRequest.AuthStatus.PENDING:
        return {"preauth_id": preauth_id, "status": preauth.auth_status}
    apply_auth_status_update(
        preauth, auth_status=PreAuthRequest.AuthStatus.ACKNOWLEDGED
    )
    return {"preauth_id": preauth_id, "status": PreAuthRequest.AuthStatus.ACKNOWLEDGED}


@shared_task(name="claims.escalate_overdue_inbox")
def escalate_overdue_inbox():
    """Bump priority on open inbox items past sla_due_at."""
    now = timezone.now()
    updated = InboxItem.objects.filter(
        status="open",
        sla_due_at__lt=now,
    ).exclude(priority="high").update(priority="high", updated_at=now)
    return {"escalated": updated}

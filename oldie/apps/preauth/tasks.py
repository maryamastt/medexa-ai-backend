from celery import shared_task
from django.utils import timezone
from apps.common.models import AsyncOperation
from apps.preauth.pipeline import assess_order

@shared_task
def run_preauth_assessment_task(
    tenant_id: str,
    order_id: str,
    actor: str,
    correlation_id: str,
    near_sla_breach: bool,
    include_narrative: bool,
    operation_id: str,
):
    """
    Celery task to run the pre-auth assessment asynchronously.
    Updates the AsyncOperation status upon completion or failure.
    """
    try:
        # Fetch the operation record to update its state to RUNNING
        operation = AsyncOperation.objects.get(id=operation_id)
        operation.status = AsyncOperation.RUNNING
        operation.save(update_fields=["status"])

        # Run the assessment
        result = assess_order(
            tenant_id=tenant_id,
            order_id=order_id,
            actor=actor,
            correlation_id=correlation_id,
            near_sla_breach=near_sla_breach,
            include_narrative=include_narrative,
        )

        # Mark as succeeded
        from apps.preauth.api_orders import _assess_to_api
        operation.succeed(result=_assess_to_api(result))

    except Exception as exc:
        import traceback
        import logging
        logger = logging.getLogger(__name__)
        logger.error(f"Pre-Auth Assessment Failed: {exc}\\n{traceback.format_exc()}")
        
        # Mark as failed
        try:
            operation = AsyncOperation.objects.get(id=operation_id)
            code = "INTERNAL_ERROR"
            if type(exc).__name__ == "OrderNotFound":
                code = "NOT_FOUND"
            elif type(exc).__name__ == "ValueError":
                code = "VALIDATION"
            operation.fail(code=code, message=str(exc))
        except Exception:
            pass

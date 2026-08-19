"""WP-49 / WP-51 — scheduled poll, inbound processing, retry, reconciliation sweep."""

from __future__ import annotations

import logging

from celery import shared_task

from apps.integrations.edch.exceptions import EdchConnectivityError, EdchTransportError
from apps.integrations.edch.retry.handler import handle_edch_task_failure
from apps.integrations.edch.transport.poller import (
    poll_all_facilities,
    search_remittances_all_facilities,
)

logger = logging.getLogger(__name__)


@shared_task(name="edch.poll_transactions", bind=True)
def poll_edch_transactions(self):
    """WP-49 poll with WP-51 transient retry."""
    try:
        count = poll_all_facilities()
        if count:
            process_pending_inbound.delay()
        return count
    except (EdchTransportError, EdchConnectivityError) as exc:
        handle_edch_task_failure(self, exc, task_name="edch.poll_transactions")


@shared_task(name="edch.search_remittances", bind=True)
def search_edch_remittances(self):
    """WP-49 EventBridge stand-in: 45-day Remittance.Advice SearchTransactions."""
    try:
        count = search_remittances_all_facilities()
        if count:
            process_pending_inbound.delay()
        return count
    except (EdchTransportError, EdchConnectivityError) as exc:
        handle_edch_task_failure(self, exc, task_name="edch.search_remittances")


@shared_task(name="edch.dispatch_outbound", bind=True)
def dispatch_outbound_task(
    self,
    tenant_id: str,
    purpose: str,
    xml_b64: str,
    correlation_id: str | None = None,
    case_id: str | None = None,
    receiver_id: str = "",
    payer_id: str = "",
    sign: bool = True,
    skip_brvr: bool = False,
):
    """Worker for per-purpose outbound queues (Celery stand-in for SQS)."""
    import base64

    from apps.integrations.edch.transport.soap_client import dispatch_xml

    xml_bytes = base64.b64decode(xml_b64)
    try:
        ack = dispatch_xml(
            xml_bytes,
            tenant_id=tenant_id,
            purpose=purpose,
            correlation_id=correlation_id,
            case_id=case_id,
            receiver_id=receiver_id,
            payer_id=payer_id,
            sign=sign,
            skip_brvr=skip_brvr,
        )
        return {"ok": ack.ok, "transaction_id": ack.transaction_id, "operation": ack.operation}
    except (EdchTransportError, EdchConnectivityError) as exc:
        handle_edch_task_failure(
            self,
            exc,
            task_name="edch.dispatch_outbound",
            tenant_id=tenant_id,
            correlation_id=correlation_id,
            context={"purpose": purpose, "case_id": case_id},
        )


@shared_task(name="edch.process_pending_inbound")
def process_pending_inbound():
    """Route unprocessed WP-49 inbound rows to WP-46/47/48 translators."""
    from apps.integrations.edch.models import EdchInboundMessage

    pending = EdchInboundMessage.objects.filter(processed_at__isnull=True).order_by(
        "created_at"
    )[:100]
    for row in pending:
        process_edch_inbound.delay(str(row.id), str(row.tenant_id))
    return len(pending)


@shared_task(name="edch.process_inbound", bind=True)
def process_edch_inbound(self, inbound_id: str, tenant_id: str):
    from apps.integrations.edch.inbound.claim_response import apply_claim_response_inbound
    from apps.integrations.edch.inbound.eligibility import apply_eligibility_inbound
    from apps.integrations.edch.inbound.remittance import apply_remittance_inbound
    from apps.integrations.edch.models import EdchInboundMessage

    row = EdchInboundMessage.objects.get(pk=inbound_id, tenant_id=tenant_id)
    purpose = row.purpose or ""
    try:
        if purpose in {"Eligibility.Response", "Eligibility.Enquiry"}:
            apply_eligibility_inbound(row)
        elif purpose in {"Prior.Authorization", "Prior.Request", "Claim.Response"}:
            apply_claim_response_inbound(row)
        elif purpose in {"Remittance.Advice", "RemittanceAdvice"}:
            apply_remittance_inbound(row, async_recon=False)
        else:
            logger.info(
                "EDCH inbound purpose not routed",
                extra={"inbound_id": inbound_id, "purpose": purpose},
            )
    except Exception as exc:
        handle_edch_task_failure(
            self,
            exc,
            task_name="edch.process_inbound",
            tenant_id=tenant_id,
            correlation_id=row.matched_correlation_id or row.message_id,
            context={"inbound_id": inbound_id, "purpose": purpose},
        )


def enqueue_remittance_received(*, tenant_id: str, payload: dict) -> None:
    remittance_received_task.delay(tenant_id, payload)


@shared_task(name="edch.remittance.received", bind=True)
def remittance_received_task(self, tenant_id: str, payload: dict):
    """WP-48 → reconciliation queue (WP-79 ingest + rollup)."""
    from apps.integrations.edch.events import REMITTANCE_RECEIVED, emit_edch_event
    from apps.reconciliation.services import DuplicateRemittance, ingest_remittance, run_reconciliation

    try:
        remittance = ingest_remittance(payload, tenant_id=tenant_id)
        recon_result = run_reconciliation(remittance)
        emit_edch_event(
            REMITTANCE_RECEIVED,
            tenant_id=tenant_id,
            correlation_id=payload.get("transaction_reference"),
            resource_type="Remittance",
            resource_id=str(remittance.id),
            payload={
                "paymentReference": remittance.payment_reference,
                "transactionReference": remittance.transaction_reference,
                "claimReference": payload.get("claim_ref"),
                "dateSettlement": payload.get("date_settlement"),
                "lineCount": remittance.lines.count(),
                "invalidDenialCodes": payload.get("invalid_denial_codes") or [],
                "eclaimPayloadId": payload.get("eclaim_payload_id"),
                "reconciliationId": str(recon_result.get("reconciliation_id") or ""),
            },
        )
        return recon_result
    except DuplicateRemittance:
        logger.info(
            "EDCH remittance duplicate suppressed",
            extra={
                "tenant_id": tenant_id,
                "transaction_reference": payload.get("transaction_reference"),
            },
        )
        return None
    except Exception as exc:
        handle_edch_task_failure(
            self,
            exc,
            task_name="edch.remittance.received",
            tenant_id=tenant_id,
            correlation_id=payload.get("transaction_reference"),
            context={"claim_ref": payload.get("claim_ref")},
        )


@shared_task(name="edch.sweep_stuck_correlations")
def sweep_stuck_edch_correlations():
    from apps.integrations.edch.retry.sweep import sweep_stuck_correlations

    return sweep_stuck_correlations()


@shared_task(name="edch.submit_eligibility")
def submit_eligibility_task(
    operation_id: str,
    tenant_id: str,
    eligibility_check_id: str | None = None,
    fhir: dict | None = None,
):
    """WP-43 — CoverageEligibilityRequest → EDCH, recording §3.10 outcome."""
    from apps.common.models import AsyncOperation
    from apps.common.tenancy import set_tenant_context
    from apps.eligibility.models import EligibilityCheck
    from apps.integrations.edch.api import map_eligibility_error
    from apps.integrations.edch.outbound.eligibility import (
        submit_eligibility,
        submit_eligibility_from_fhir,
    )

    operation = AsyncOperation.objects.get(pk=operation_id)
    set_tenant_context(tenant_id)
    operation.status = AsyncOperation.RUNNING
    operation.save(update_fields=["status"])
    try:
        if eligibility_check_id:
            check = EligibilityCheck.objects.get(
                pk=eligibility_check_id, tenant_id=tenant_id
            )
            result = submit_eligibility(check)
        elif fhir:
            result = submit_eligibility_from_fhir(fhir, tenant_id=tenant_id)
        else:
            operation.fail("VALIDATION_FAILED", "No eligibility enquiry payload.")
            return
    except Exception as exc:  # noqa: BLE001 - terminal failure must be reportable
        code, message = map_eligibility_error(exc)
        logger.exception(
            "EDCH eligibility enquiry failed",
            extra={"operation_id": operation.operation_ref, "tenant_id": tenant_id},
        )
        operation.fail(code, message)
        return

    operation.resource_url = (
        f"/api/eligibility/{eligibility_check_id}"
        if eligibility_check_id
        else "/api/integrations/edch/eligibility"
    )
    operation.save(update_fields=["resource_url"])
    operation.succeed(
        {
            "correlationId": result.correlation_id,
            "senderId": result.sender_id,
            "receiverId": result.receiver_id,
            "payerId": result.payer_id,
            "viaTpa": result.via_tpa,
            "queued": result.queued,
            "status": result.status,
        }
    )


@shared_task(name="edch.submit_prior_request")
def submit_prior_request_task(operation_id: str, tenant_id: str, case_id: str):
    """WP-44 — Prior.Request → EDCH, recording §3.10 outcome."""
    from apps.claims.models import Case
    from apps.common.models import AsyncOperation
    from apps.common.tenancy import set_tenant_context
    from apps.integrations.edch.api import map_prior_request_error
    from apps.integrations.edch.outbound.prior_request import submit_prior_request

    operation = AsyncOperation.objects.get(pk=operation_id)
    set_tenant_context(tenant_id)
    operation.status = AsyncOperation.RUNNING
    operation.save(update_fields=["status"])
    try:
        case = Case.objects.get(pk=case_id, tenant_id=tenant_id)
        result = submit_prior_request(case)
    except Exception as exc:  # noqa: BLE001 - terminal failure must be reportable
        code, message = map_prior_request_error(exc)
        logger.exception(
            "EDCH Prior.Request failed",
            extra={"operation_id": operation.operation_ref, "tenant_id": tenant_id},
        )
        operation.fail(code, message)
        return

    operation.resource_url = f"/api/cases/{case_id}/preauth"
    operation.save(update_fields=["resource_url"])
    operation.succeed(
        {
            "correlationId": result.correlation_id,
            "authorizationId": result.authorization_id,
            "senderId": result.sender_id,
            "receiverId": result.receiver_id,
            "payerId": result.payer_id,
            "queued": result.queued,
            "signed": result.signed,
            "status": result.status,
        }
    )


@shared_task(name="edch.submit_claim_submission")
def submit_claim_submission_task(operation_id: str, tenant_id: str, case_id: str):
    """WP-45 — Claim.Submission → EDCH, recording §3.10 outcome."""
    from apps.claims.models import Case
    from apps.common.models import AsyncOperation
    from apps.common.tenancy import set_tenant_context
    from apps.integrations.edch.api import map_claim_submission_error
    from apps.integrations.edch.outbound.claim_submission import submit_claim_submission

    operation = AsyncOperation.objects.get(pk=operation_id)
    set_tenant_context(tenant_id)
    operation.status = AsyncOperation.RUNNING
    operation.save(update_fields=["status"])
    try:
        case = Case.objects.get(pk=case_id, tenant_id=tenant_id)
        result = submit_claim_submission(case)
    except Exception as exc:  # noqa: BLE001 - terminal failure must be reportable
        code, message = map_claim_submission_error(exc)
        logger.exception(
            "EDCH Claim.Submission failed",
            extra={"operation_id": operation.operation_ref, "tenant_id": tenant_id},
        )
        operation.fail(code, message)
        return

    operation.resource_url = f"/api/cases/{case_id}"
    operation.save(update_fields=["resource_url"])
    operation.succeed(
        {
            "correlationId": result.correlation_id,
            "claimId": result.xml.claim_id,
            "senderId": result.sender_id or result.xml.sender_id,
            "receiverId": result.receiver_id or result.xml.receiver_id,
            "payerId": result.payer_id or result.xml.payer_id,
            "queued": result.queued,
            "signed": result.signed,
            "status": result.status,
            "eclaimPayloadId": result.eclaim_payload_id,
        }
    )

"""
Asynchronous reconciliation work behind the §3.10 202 responses.

Ingest touches the DHPO adapter and then runs the whole WP-80..82 pipeline, so
the specification requires it to be accepted rather than awaited.
"""
from __future__ import annotations

import base64
import json
import logging

from celery import shared_task

from apps.accounts.models import Tenant
from apps.common.models import AsyncOperation
from apps.common.tenancy import set_tenant_context

logger = logging.getLogger(__name__)


def decode_era_payload(raw: str) -> dict:
    """Accept the spec's base64 body, or a plain JSON ERA for local testing.

    The DHPO XML adapter is not built yet (LLD §8.5), so a base64 payload is
    expected to wrap the same JSON shape ingest_remittance already parses.
    """
    if isinstance(raw, dict):
        return raw
    text = raw
    try:
        text = base64.b64decode(raw, validate=True).decode("utf-8")
    except Exception:  # noqa: BLE001 - not base64; treat as inline JSON
        pass
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"payload does not parse as a Remittance.Advice body: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("payload does not parse as a Remittance.Advice body")
    return payload


@shared_task(name="reconciliation.ingest_remittance")
def ingest_remittance_task(operation_id: str, tenant_id: str, payload: dict, *, replay: bool = False):
    """Run WP-79 ingest + WP-80..82 reconciliation, recording the outcome."""
    from apps.reconciliation.services import (
        DuplicateRemittance,
        ingest_remittance,
        run_reconciliation,
    )

    operation = AsyncOperation.objects.get(pk=operation_id)
    tenant = Tenant.objects.get(pk=tenant_id)
    set_tenant_context(tenant_id)

    operation.status = AsyncOperation.RUNNING
    operation.save(update_fields=["status"])
    try:
        remittance = ingest_remittance(payload, tenant=tenant, allow_replay=replay)
        result = run_reconciliation(remittance)
    except DuplicateRemittance as exc:
        operation.fail("DUPLICATE_RESOURCE", str(exc))
        return
    except ValueError as exc:
        operation.fail("VALIDATION_FAILED", str(exc))
        return
    except Exception as exc:  # noqa: BLE001 - terminal failure must be reportable
        logger.exception("Remittance ingest failed for operation %s", operation.operation_ref)
        operation.fail("INTERNAL_ERROR", str(exc))
        return

    operation.resource_url = f"/api/remittances/{remittance.id}"
    operation.save(update_fields=["resource_url"])
    operation.succeed({k: str(v) for k, v in result.items()})

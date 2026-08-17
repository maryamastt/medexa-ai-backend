"""
ERA → Group I reconciliation handoff.

Calls only the public reconciliation service entry points — does not modify
apps/reconciliation internals.
"""
from __future__ import annotations

from typing import Any

from apps.claims.models import Case
from apps.common.enums import SubmissionStatus
from apps.reconciliation.services import ingest_remittance, run_reconciliation


class EraHandoffError(ValueError):
    """ERA arrived before the claim reached AwaitRemittance (Acknowledged)."""


def ingest_era_and_reconcile(
    case: Case,
    payload: dict[str, Any],
    *,
    tenant=None,
    actor=None,
    allow_replay: bool = False,
) -> tuple[Any, dict]:
    """Ingest Remittance.Advice and run WP-80..82 for an acknowledged claim.

    Preconditions:
      - Case.submission_status == Acknowledged (AwaitRemittance)
      - payload resolves to the case's claim_submission via claim_ref

    Returns `(remittance, run_reconciliation_result)`.
    """
    case.refresh_from_db()
    if case.submission_status != SubmissionStatus.ACKNOWLEDGED:
        raise EraHandoffError(
            f"Case {case.case_ref} is not awaiting remittance "
            f"(submission_status={case.submission_status!r})."
        )

    tenant = tenant or case.tenant
    remittance = ingest_remittance(payload, tenant=tenant, allow_replay=allow_replay)
    if remittance.claim_submission.case_id != case.id:
        raise EraHandoffError(
            f"ERA claim_ref resolved to a different case than {case.case_ref}."
        )

    result = run_reconciliation(remittance, actor=actor)
    return remittance, result

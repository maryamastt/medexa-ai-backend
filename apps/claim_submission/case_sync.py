"""
Synchronise Case 5-axis status with Claim Submission lifecycle transitions.

Uses the existing public `claim_status_service` only — no billing/payment
changes on submit/reject/ack unless explicitly part of pre-auth handoff.
"""
from __future__ import annotations

from uuid import uuid4

from apps.claims.models import Case
from apps.claims.services.status import claim_status_service
from apps.common.enums import CaseStatusField, SubmissionStatus
from apps.claim_submission.events import (
    EVENT_CLAIM_ACKNOWLEDGED,
    EVENT_CLAIM_REJECTED,
    EVENT_CLAIM_SUBMITTED,
    emit,
)


# LLD §12.H / reference flow: Acknowledged on the Case submission axis is the
# AwaitRemittance waiting state — the claim is accepted by DHPO and waits for
# Remittance.Advice. There is no separate WorkflowStep enum value for this.
AWAIT_REMITTANCE_SUBMISSION_STATUS = SubmissionStatus.ACKNOWLEDGED


def _correlation_id(case: Case) -> str:
    return str(case.id)


def sync_case_on_submit(case: Case, *, actor=None, claim_submission_id=None) -> Case:
    """Submitted claim transmitted — advance Case.submission_status only."""
    claim_status_service.transition(
        case,
        to_status=SubmissionStatus.SUBMITTED,
        field=CaseStatusField.SUBMISSION_STATUS,
        actor=actor,
        reason="Claim transmitted to DHPO/EDCH (WP-75).",
    )
    emit(
        EVENT_CLAIM_SUBMITTED,
        tenant_id=case.tenant_id,
        correlation_id=_correlation_id(case),
        payload={
            "caseId": str(case.id),
            "caseRef": case.case_ref,
            "claimSubmissionId": str(claim_submission_id) if claim_submission_id else None,
        },
    )
    case.refresh_from_db()
    return case


def sync_case_on_acknowledge(case: Case, *, actor=None, claim_submission_id=None) -> Case:
    """DHPO acknowledgement — AwaitRemittance (submission_status=Acknowledged).

    Does NOT invoke reconciliation; ERA ingest is a separate step (see
    reconciliation_handoff.py).
    """
    if case.submission_status == AWAIT_REMITTANCE_SUBMISSION_STATUS:
        return case

    claim_status_service.transition(
        case,
        to_status=AWAIT_REMITTANCE_SUBMISSION_STATUS,
        field=CaseStatusField.SUBMISSION_STATUS,
        actor=actor,
        reason="Claim acknowledged by DHPO — awaiting Remittance.Advice (AwaitRemittance).",
    )
    emit(
        EVENT_CLAIM_ACKNOWLEDGED,
        tenant_id=case.tenant_id,
        correlation_id=_correlation_id(case),
        payload={
            "caseId": str(case.id),
            "caseRef": case.case_ref,
            "claimSubmissionId": str(claim_submission_id) if claim_submission_id else None,
            "awaitRemittance": True,
        },
    )
    case.refresh_from_db()
    return case


def sync_case_on_reject(case: Case, *, actor=None, claim_submission_id=None) -> Case:
    """Technical DHPO rejection / Failed-Upload — correction loop (WP-77)."""
    if case.submission_status == SubmissionStatus.REJECTED:
        return case

    claim_status_service.transition(
        case,
        to_status=SubmissionStatus.REJECTED,
        field=CaseStatusField.SUBMISSION_STATUS,
        actor=actor,
        reason="Claim rejected by DHPO/EDCH — technical correction required (WP-77).",
    )
    emit(
        EVENT_CLAIM_REJECTED,
        tenant_id=case.tenant_id,
        correlation_id=_correlation_id(case),
        payload={
            "caseId": str(case.id),
            "caseRef": case.case_ref,
            "claimSubmissionId": str(claim_submission_id) if claim_submission_id else None,
            "kind": "FAILED_UPLOAD",
        },
    )
    case.refresh_from_db()
    return case


def new_correlation_id() -> str:
    return str(uuid4())

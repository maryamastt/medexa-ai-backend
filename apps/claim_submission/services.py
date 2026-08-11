"""Handoff + DHPO submit stub against new ClaimSubmission schema (no AgentRun)."""

from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from apps.audit.services import log_event
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Claim
from apps.claims.services.status import claim_status_service
from apps.common.enums import ClaimSubmissionStatus, SubmissionStatus


def _audit(action: str, submission: ClaimSubmission, claim: Claim, *, actor=None, **payload):
    log_event(
        action=action,
        entity_type="ClaimSubmission",
        entity_id=str(submission.id),
        organization=getattr(claim, "organization", None) or getattr(claim, "tenant", None),
        actor=actor,
        actor_type="agent",
        claim_id=claim.claim_number,
        payload=payload,
    )


def sim_dhpo_submit(payload: str) -> tuple[str, bool, dict]:
    ref = f"DHPO-SIM-{timezone.now().strftime('%Y%m%d%H%M%S')}"
    return ref, True, {"ok": True}


def build_eclaim_payload(claim: Claim) -> str:
    lines = list(claim.service_lines.all()[:50])
    cpts = ",".join(ln.code for ln in lines if ln.code)
    payer = getattr(claim.payer, "code", "") if claim.payer_id else ""
    return (
        f'<?xml version="1.0"?>\n'
        f'<eClaim claimNumber="{claim.claim_number}" payer="{payer}" cpts="{cpts}" />\n'
    )


def scrub_claim_for_submission(claim: Claim) -> list[str]:
    errors: list[str] = []
    if not claim.case_ref:
        errors.append("missing_claim_number")
    if not claim.payer_id:
        errors.append("missing_payer")
    if not claim.patient_id:
        errors.append("missing_patient")
    if not claim.service_lines.exists():
        errors.append("missing_claim_lines")
    return errors


@transaction.atomic
def handoff_to_submission(claim: Claim, *, actor=None, reason: str = "") -> ClaimSubmission:
    claim = Claim.objects.select_related("tenant", "payer").get(pk=claim.pk)
    reason = reason or "Handoff to claim submission"

    claim_status_service.transition(
        claim,
        to_status=SubmissionStatus.READY,
        actor=actor,
        reason=reason,
        source="agent",
        field="submission_status",
    )
    claim.refresh_from_db()

    existing = (
        ClaimSubmission.objects.filter(
            case=claim,
            status=ClaimSubmissionStatus.SCRUBBING,
        )
        .order_by("-created_at")
        .first()
    )
    if existing:
        return existing

    net = sum(
        (ln.requested_amount_aed or Decimal("0") for ln in claim.service_lines.all()),
        Decimal("0"),
    )
    submission = ClaimSubmission.objects.create(
        tenant_id=claim.tenant_id,
        case=claim,
        claim_id=claim.case_ref,
        payer=claim.payer,
        gross_aed=net,
        net_aed=net,
        status=ClaimSubmissionStatus.SCRUBBING,
    )
    _audit("submission.handoff", submission, claim, actor=actor, status=submission.status, reason=reason)
    return submission


@transaction.atomic
def submit_claim_to_dhpo(
    submission: ClaimSubmission, *, actor=None
) -> tuple[ClaimSubmission, str]:
    submission = ClaimSubmission.objects.select_related(
        "case", "case__tenant", "payer"
    ).get(pk=submission.pk)
    claim = submission.case

    if submission.status not in (
        ClaimSubmissionStatus.SCRUBBING,
        ClaimSubmissionStatus.SUBMITTED,
    ):
        raise ValueError(
            f"Cannot submit from status={submission.status}; need Scrubbing/Submitted."
        )

    submission.status = ClaimSubmissionStatus.SCRUBBING
    submission.save(update_fields=["status", "updated_at"])

    scrub_errors = scrub_claim_for_submission(claim)
    if scrub_errors:
        submission.status = ClaimSubmissionStatus.REJECTED
        submission.save(update_fields=["status", "updated_at"])
        return submission, "sim"

    payload = build_eclaim_payload(claim)
    ref, accepted, _raw = sim_dhpo_submit(payload)
    if not accepted:
        submission.status = ClaimSubmissionStatus.REJECTED
        submission.save(update_fields=["status", "updated_at"])
        return submission, "sim"

    now = timezone.now()
    submission.status = ClaimSubmissionStatus.ACKNOWLEDGED
    submission.payment_reference = ref
    submission.submitted_at = now
    submission.acknowledged_at = now
    submission.save(
        update_fields=[
            "status",
            "payment_reference",
            "submitted_at",
            "acknowledged_at",
            "updated_at",
        ]
    )
    _audit("submission.submit", submission, claim, actor=actor, accepted=True, mode="sim", reference=ref)

    claim_status_service.transition(
        claim,
        to_status=SubmissionStatus.SUBMITTED,
        actor=actor,
        reason=f"DHPO submit {ref}",
        source="agent",
        field="submission_status",
    )
    return submission, "sim"

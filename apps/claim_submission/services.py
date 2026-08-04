"""Handoff + DHPO/eClaimLink submit (sim transport until live credentials)."""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.claim_submission.models import ClaimSubmission
from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Claim
from apps.claims.services.status import claim_status_service


def _audit(action: str, submission: ClaimSubmission, claim: Claim, *, actor=None, **payload):
    log_event(
        action=action,
        entity_type="ClaimSubmission",
        entity_id=str(submission.id),
        organization=claim.organization,
        actor=actor,
        actor_type="agent",
        claim_id=claim.claim_number,
        payload=payload,
    )


def sim_dhpo_submit(payload: str) -> tuple[str, bool, dict]:
    """In-process stand-in until live DHPO credentials exist. Returns (ref, accepted, raw)."""
    ref = f"DHPO-SIM-{timezone.now().strftime('%Y%m%d%H%M%S')}"
    return ref, True, {"ok": True}


def build_eclaim_payload(claim: Claim) -> str:
    """Minimal eClaim-shaped payload for storage; not production X12/DHPO XML."""
    lines = list(claim.lines.all().order_by("line_number"))
    cpts = ",".join(ln.cpt_code for ln in lines if ln.cpt_code)
    member = getattr(claim.coverage, "member_id", "") if claim.coverage_id else ""
    payer = getattr(claim.payer, "code", "") if claim.payer_id else ""
    return (
        f'<?xml version="1.0"?>\n'
        f"<eClaim claimNumber=\"{claim.claim_number}\" payer=\"{payer}\" "
        f"member=\"{member}\" cpts=\"{cpts}\" />\n"
    )


def scrub_claim_for_submission(claim: Claim) -> list[str]:
    """Return list of blocking scrub errors (empty = pass)."""
    errors: list[str] = []
    if not claim.claim_number:
        errors.append("missing_claim_number")
    if not claim.payer_id:
        errors.append("missing_payer")
    if not claim.patient_id:
        errors.append("missing_patient")
    if not claim.lines.exists():
        errors.append("missing_claim_lines")
    elif not any(ln.cpt_code for ln in claim.lines.all()):
        errors.append("missing_cpt_codes")
    return errors


@transaction.atomic
def handoff_to_submission(claim: Claim, *, actor=None, reason: str = "") -> ClaimSubmission:
    """
    After pre-auth not required (or cleared): mark claim APPROVED for submission
    and open a READY ClaimSubmission row. Does not call live DHPO/EDI.
    """
    claim = Claim.objects.select_related("organization", "payer").get(pk=claim.pk)
    reason = reason or "Pre-auth cleared; hand off to claim submission"

    if claim.status == Claim.Status.PREAUTH_DONE:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.APPROVED,
            actor=actor,
            reason=reason,
            source="agent",
        )
        claim.refresh_from_db()
    elif claim.status != Claim.Status.APPROVED:
        raise InvalidClaimTransition(
            f"Cannot hand off claim {claim.claim_number} from '{claim.status}' "
            f"to submission; need '{Claim.Status.PREAUTH_DONE}' or "
            f"'{Claim.Status.APPROVED}'."
        )

    existing = (
        ClaimSubmission.objects.filter(
            claim=claim,
            status__in=(
                ClaimSubmission.Status.DRAFT,
                ClaimSubmission.Status.SCRUBBING,
                ClaimSubmission.Status.READY,
            ),
        )
        .order_by("-id")
        .first()
    )
    if existing:
        return existing

    agent, _ = Agent.objects.get_or_create(
        agent_type=Agent.AgentType.SUBMISSION,
        defaults={"name": "Claim Submission Agent", "version": "1.0.0"},
    )
    run = AgentRun.objects.create(
        claim=claim,
        agent=agent,
        mode=AgentRun.Mode.SHADOW,
        status=AgentRun.Status.COMPLETED,
        started_at=timezone.now(),
        completed_at=timezone.now(),
    )
    AgentDecision.objects.create(
        agent_run=run,
        decision=AgentDecision.Decision.APPROVE,
        confidence_score=0.9,
        reasoning_text=reason,
        recommended_action="Proceed to DHPO/eClaimLink submit",
    )
    submission = ClaimSubmission.objects.create(
        claim=claim,
        agent_run=run,
        status=ClaimSubmission.Status.READY,
        scrub_report={"handoff": "preauth_not_required", "edi": "pending"},
    )
    _audit("submission.handoff", submission, claim, actor=actor, status=submission.status, reason=reason)
    return submission


@transaction.atomic
def submit_claim_to_dhpo(
    submission: ClaimSubmission, *, actor=None
) -> tuple[ClaimSubmission, str]:
    """
    READY → scrub → sim submit → ACKNOWLEDGED (claim APPROVED → SUBMITTED).
    Returns (submission, transport_mode).
    """
    submission = ClaimSubmission.objects.select_related(
        "claim", "claim__organization", "claim__payer", "claim__coverage", "claim__patient"
    ).get(pk=submission.pk)
    claim = submission.claim

    if submission.status != ClaimSubmission.Status.READY:
        raise ValueError(f"Cannot submit from status={submission.status}; need READY.")

    submission.status = ClaimSubmission.Status.SCRUBBING
    submission.save(update_fields=["status", "updated_at"])

    scrub_errors = scrub_claim_for_submission(claim)
    scrub_report = dict(submission.scrub_report or {})
    scrub_report["scrub_errors"] = scrub_errors
    scrub_report["scrubbed_at"] = timezone.now().isoformat()
    _audit("submission.scrub", submission, claim, actor=actor, errors=scrub_errors)
    if scrub_errors:
        submission.status = ClaimSubmission.Status.REJECTED
        submission.rejection_reason = "; ".join(scrub_errors)
        submission.scrub_report = scrub_report
        submission.save(
            update_fields=["status", "rejection_reason", "scrub_report", "updated_at"]
        )
        return submission, "sim"

    payload = build_eclaim_payload(claim)
    ref, accepted, raw = sim_dhpo_submit(payload)
    submission.eclaim_xml = payload
    submission.scrub_report = scrub_report

    if not accepted:
        submission.status = ClaimSubmission.Status.REJECTED
        submission.rejection_reason = str(raw.get("error") or "dhpo_rejected")
        submission.save(
            update_fields=["status", "rejection_reason", "eclaim_xml", "scrub_report", "updated_at"]
        )
        _audit("submission.submit", submission, claim, actor=actor, accepted=False, mode="sim", raw=raw)
        return submission, "sim"

    now = timezone.now()
    submission.status = ClaimSubmission.Status.ACKNOWLEDGED
    submission.dhpo_reference = ref
    submission.submitted_at = now
    submission.acknowledged_at = now
    submission.save(
        update_fields=[
            "status",
            "dhpo_reference",
            "submitted_at",
            "acknowledged_at",
            "eclaim_xml",
            "scrub_report",
            "updated_at",
        ]
    )
    _audit(
        "submission.submit",
        submission,
        claim,
        actor=actor,
        accepted=True,
        mode="sim",
        reference=ref,
    )

    claim.refresh_from_db()
    if claim.status == Claim.Status.APPROVED:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.SUBMITTED,
            actor=actor,
            reason=f"DHPO submit {ref}",
            source="agent",
        )
    elif claim.status != Claim.Status.SUBMITTED:
        raise InvalidClaimTransition(
            f"Cannot mark claim {claim.claim_number} submitted from '{claim.status}'; "
            f"need '{Claim.Status.APPROVED}'."
        )

    return submission, "sim"

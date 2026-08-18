"""When a case enters the Claim Submission stage, ensure a `claim_submission`
work item exists (WP-71) so `GET /api/case/<uuid>/submission/` is not 404."""

from __future__ import annotations

from apps.claim_submission.exceptions import ClaimAssemblyBlocked
from apps.claim_submission.services import assemble_claim_submission
from apps.common.enums import BillingStatus, CaseStatus


def ensure_claim_submission_for_stage(case, *, actor=None) -> None:
    """Create (or return existing) ClaimSubmission when the case is approved
    and billing has reached ClaimReady — the FE submission agent entry point."""
    if case.status != CaseStatus.APPROVED:
        return
    if case.billing_status != BillingStatus.CLAIM_READY:
        return
    try:
        assemble_claim_submission(case, actor=actor)
    except ClaimAssemblyBlocked:
        # Upstream gates (open query, missing lines, etc.) — submission is
        # created once those are satisfied and the transition is retried.
        pass

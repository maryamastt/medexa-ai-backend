"""Persist WP-52 findings onto claim_submission.scrub_finding (Group H WP-72)."""

from __future__ import annotations

from apps.claim_submission.models import ClaimSubmission, ScrubFinding
from apps.integrations.edch.brvr.engine import BrvrResult
from apps.rules.models import BrvrRule


def persist_scrub_findings(submission: ClaimSubmission, result: BrvrResult) -> int:
    """Replace prior scrub rows for this submission with the latest BRVR result."""
    ScrubFinding.objects.filter(claim_submission=submission).delete()
    written = 0
    for finding in result.findings:
        if not BrvrRule.objects.filter(ecl_vr_id=finding.ecl_vr_id).exists():
            continue
        ScrubFinding.objects.create(
            tenant_id=submission.tenant_id,
            claim_submission=submission,
            brvr_rule_id=finding.ecl_vr_id,
            object=finding.object,
            element=finding.element,
            message=finding.message,
            severity=finding.severity,
            fix=finding.required_fix,
        )
        written += 1
    return written

"""
WP-52 — mandatory BRVR gate before WP-50 signing / WP-49 transmit.

Call ``require_brvr_pass`` from every outbound XML path. Eligibility JSON is
not an eClaim XML transaction and is not gated here.
"""

from __future__ import annotations

from xml.etree import ElementTree as ET

from apps.claim_submission.models import ClaimSubmission
from apps.common.enums import EclaimTransactionType
from apps.integrations.edch.brvr.engine import BrvrResult, validate_xml
from apps.integrations.edch.brvr.scrub import persist_scrub_findings
from apps.integrations.edch.exceptions import EdchScrubBlockedError

_ROOT_TO_TXN = {
    "Claim.Submission": EclaimTransactionType.CLAIM_SUBMISSION,
    "Prior.Request": EclaimTransactionType.PRIOR_REQUEST,
}


def infer_transaction_type(xml_bytes: bytes) -> str:
    root = ET.fromstring(xml_bytes)
    tag = root.tag.split("}", 1)[-1]
    return _ROOT_TO_TXN.get(tag, EclaimTransactionType.CLAIM_SUBMISSION)


def require_brvr_pass(
    xml_bytes: bytes,
    *,
    transaction_type: str | None = None,
    submission: ClaimSubmission | None = None,
) -> BrvrResult:
    """
    Run WP-52 evaluators. Blockers must be empty before WP-50 signing.

    An empty register (no BrvrRule rows) is a pass — tests and first boot
    still render XML; production import_brvr_register loads the DHA base.
    """
    txn = transaction_type or infer_transaction_type(xml_bytes)
    result = validate_xml(xml_bytes, transaction_type=txn)
    if submission is not None:
        persist_scrub_findings(submission, result)
    if result.passed:
        return result
    cited = ", ".join(result.cited_rule_ids()) or "BRVR"
    raise EdchScrubBlockedError(
        f"{txn} blocked by BRVR ({cited}).",
        findings=[f.as_dict() for f in result.blockers],
    )

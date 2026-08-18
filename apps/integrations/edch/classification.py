"""
WP-47 — classify inbound pre-auth payloads.

Ack / timeout stay on the transport path. Technical DHPO rejects go to the
correction loop (WP-51). Only a clinical decision may set DecisionStatus.
"""

from __future__ import annotations

from apps.integrations.edch.parsers.prior_authorization_response import (
    ParsedPriorAuthorization,
)

ACK = "Ack"
TECHNICAL_REJECT = "TechnicalReject"
CLINICAL_DECISION = "ClinicalDecision"
TIMEOUT = "Timeout"

_CLINICAL_TOKENS = frozenset(
    {
        "yes",
        "no",
        "approved",
        "denied",
        "partial",
        "partiallyapproved",
        "partially_approved",
        "moreinformationrequired",
        "more_information_required",
        "info",
        "information",
        "requestinformation",
        "pendinginfo",
    }
)


def classify_prior_authorization(parsed: ParsedPriorAuthorization) -> str:
    """Return Ack | TechnicalReject | ClinicalDecision | Timeout."""
    if parsed.timeout:
        return TIMEOUT
    clinical = _has_clinical_signal(parsed)
    technical = bool(parsed.technical_errors) or parsed.error_flag is True
    if technical and not clinical:
        return TECHNICAL_REJECT
    if clinical:
        return CLINICAL_DECISION
    return ACK


def _has_clinical_signal(parsed: ParsedPriorAuthorization) -> bool:
    token = (parsed.result or "").replace(" ", "").replace("-", "").lower()
    if token in _CLINICAL_TOKENS:
        return True
    if parsed.denial_codes:
        return True
    if parsed.missing_documents:
        return True
    return any((a.result or a.denial_code) for a in parsed.activities)

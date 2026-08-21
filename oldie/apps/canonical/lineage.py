"""HLD §7.1: rules decide; Claude explains. Provenance must not invert that."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.constants import CODE_DOMAIN_RULE, DECIDING_AGENTS
from apps.canonical.errors import CanonicalValidationError, Issue

_DECISION_TYPES = frozenset(
    {
        "Claim",
        "ClaimResponse",
        "CoverageEligibilityResponse",
        "ExplanationOfBenefit",
        "PaymentReconciliation",
    }
)


class LineageError(CanonicalValidationError):
    pass


def assert_decision_split(
    *,
    deciding_agent: str,
    rule_ids: list[str],
    model_invocation_id: UUID | None,
    resource_type: str,
) -> None:
    """
    model_invocation_id may sit next to rule_ids (rule decided, Claude explained).
    Forbidden: deciding_agent=model with no rule_ids on a decision resource.
    """
    if deciding_agent not in DECIDING_AGENTS:
        raise LineageError(
            issues=[
                Issue(
                    path="provenance.deciding_agent",
                    issue="unknown_agent",
                    code=CODE_DOMAIN_RULE,
                    value=deciding_agent,
                    http_status=422,
                )
            ],
            message="deciding_agent must be rule, human, system, or model.",
        )
    if resource_type in _DECISION_TYPES and deciding_agent == "model" and not rule_ids:
        raise LineageError(
            issues=[
                Issue(
                    path="provenance.deciding_agent",
                    issue="model_cannot_decide",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ],
            message="A model cannot be the sole decision source for this resource (HLD: rules decide).",
        )
    # Keep the argument in the signature for callers; authority is not the model alone.
    _ = model_invocation_id

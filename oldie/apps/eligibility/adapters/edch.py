from typing import Any, Mapping

from .base import PayerAdapter, PayerResult


class EdchPayerAdapter(PayerAdapter):
    """Start Visit Eligibility in a pending state before EDCH dispatch."""

    def lookup(
        self,
        payload: Mapping[str, Any],
        request_id: str,
        scenario: str = "eligible",
    ) -> PayerResult:
        del payload, scenario
        return PayerResult(
            records=(),
            status="PENDING",
            reference_id=f"EDCH-{request_id}",
            error_code="EDCH_PENDING",
            error_message="EDCH/DHPO eligibility verification is pending.",
        )

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Mapping


@dataclass(frozen=True)
class PayerEligibilityRecord:
    full_name: str
    emirates_id: str
    date_of_birth: date
    payer_id: str
    member_id: str
    policy_number: str
    membership_active: bool
    coverage_effective_from: date
    coverage_effective_to: date
    covered_procedure_categories: tuple[str, ...]
    benefit_details: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class PayerResult:
    records: tuple[PayerEligibilityRecord, ...]
    status: str = "SUCCESS"
    reference_id: str = ""
    error_code: str | None = None
    error_message: str | None = None


class PayerAdapter(ABC):
    """Replaceable boundary for DHPO/eClaimLink or another payer integration."""

    @abstractmethod
    def lookup(self, payload: Mapping[str, Any], request_id: str) -> PayerResult:
        """Return normalized payer records without exposing a vendor payload."""

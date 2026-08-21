"""
Claim assembly stub — AttestedCode/ProposedCode removed; not wired to new schema yet.
"""

from __future__ import annotations

from decimal import Decimal

from apps.claims.exceptions import ClaimAssemblyError
from apps.claims.models import Claim
from apps.encounters.models import Encounter


class ClaimAssemblyService:
    def create_from_attested_encounter(
        self,
        encounter: Encounter,
        *,
        actor=None,
        fire_eligibility: bool = True,
        unit_price_default: Decimal = Decimal("0.00"),
    ) -> tuple[Claim, bool]:
        raise ClaimAssemblyError(
            "Claim assembly from encounter is not wired to the new schema yet.",
            code="not_implemented",
        )


claim_assembly_service = ClaimAssemblyService()

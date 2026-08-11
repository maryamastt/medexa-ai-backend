"""
Eligibility kickoff stub — AgentRun removed; writes a minimal EligibilityCheck row.
"""

from __future__ import annotations

from django.utils import timezone

from apps.claims.models import Claim
from apps.common.enums import EligibilityStatus, NetworkStatus
from apps.eligibility.models import EligibilityCheck


def kickoff_eligibility_agent(claim: Claim, *, actor=None) -> EligibilityCheck:
    """Create/refresh a draft eligibility check for the case (no AgentRun)."""
    check, _ = EligibilityCheck.objects.update_or_create(
        tenant_id=claim.tenant_id,
        case=claim,
        defaults={
            "status": EligibilityStatus.CHECKING,
            "verification_method": "stub",
            "network_status": NetworkStatus.UNKNOWN,
            "requested_at": timezone.now(),
        },
    )
    return check

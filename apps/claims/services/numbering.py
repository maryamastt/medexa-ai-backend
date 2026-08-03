"""Claim number generation (business key for ijaza CLM-####)."""

from __future__ import annotations

from django.db import transaction
from django.db.models import Max

from apps.claims.models import Claim


def next_claim_number(*, organization_id: int | None = None) -> str:
    """
    Generate a unique claim_number like CLM-1001.
    Uses max existing numeric suffix + 1 under a transaction.
    """
    with transaction.atomic():
        qs = Claim.objects.select_for_update().filter(claim_number__startswith="CLM-")
        if organization_id:
            qs = qs.filter(organization_id=organization_id)
        latest = qs.aggregate(m=Max("id"))
        # Prefer parsing existing numbers
        max_n = 1000
        for num in qs.values_list("claim_number", flat=True)[:5000]:
            try:
                n = int(str(num).split("-", 1)[1])
                if n > max_n:
                    max_n = n
            except (IndexError, ValueError):
                continue
        # If no rows, start at 1001 (ijaza-style)
        candidate = max_n + 1 if qs.exists() else 1001
        # Collision-safe loop
        while Claim.objects.filter(claim_number=f"CLM-{candidate}").exists():
            candidate += 1
        return f"CLM-{candidate}"

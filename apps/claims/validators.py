"""UAE Emirates ID format validation — 784-YYYY-NNNNNNN-N (15 digits)."""
from __future__ import annotations

import re

from apps.claims.exceptions import EmiratesIdValidationError

EMIRATES_ID_RE = re.compile(r"^784-\d{4}-\d{7}-\d$")


def validate_emirates_id(value: str, *, required: bool = True) -> str:
    value = (value or "").strip()
    if not value:
        if required:
            raise EmiratesIdValidationError("Emirates ID is required.")
        return ""
    if not EMIRATES_ID_RE.match(value):
        raise EmiratesIdValidationError(
            "Emirates ID must match the format 784-YYYY-NNNNNNN-N."
        )
    return value

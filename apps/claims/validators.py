"""UAE / health-compliance validators for claims domain."""

from __future__ import annotations

import re

from apps.claims.exceptions import EmiratesIdValidationError

# UAE Emirates ID: 784-YYYY-XXXXXXX-X (digits; hyphens optional)
_EMIRATES_ID_RE = re.compile(r"^784-?\d{4}-?\d{7}-?\d$")


def normalize_emirates_id(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    if len(digits) != 15:
        return (value or "").strip()
    return f"{digits[0:3]}-{digits[3:7]}-{digits[7:14]}-{digits[14]}"


def validate_emirates_id(value: str, *, required: bool = False) -> str:
    """
    Validate Emirates ID for payer demographic matching.
    Returns normalized form. Empty allowed unless required=True.
    """
    raw = (value or "").strip()
    if not raw:
        if required:
            raise EmiratesIdValidationError(
                "Emirates ID is required for UAE payer demographic matching."
            )
        return ""
    normalized = normalize_emirates_id(raw)
    if not _EMIRATES_ID_RE.match(normalized.replace(" ", "")):
        # Also accept compacted digits-only check
        digits = re.sub(r"\D", "", raw)
        if not (digits.startswith("784") and len(digits) == 15):
            raise EmiratesIdValidationError(
                "Emirates ID must look like 784-YYYY-XXXXXXX-X."
            )
        normalized = normalize_emirates_id(raw)
    return normalized


def mask_emirates_id(value: str) -> str:
    """PHI-safe logging: show last 4 only."""
    digits = re.sub(r"\D", "", value or "")
    if len(digits) < 4:
        return "***"
    return f"***{digits[-4:]}"

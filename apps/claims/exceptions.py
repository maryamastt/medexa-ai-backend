"""Exceptions for the 5-axis Case status service (apps.claims.services.status)."""
from __future__ import annotations


class InvalidClaimTransition(Exception):
    """Raised when a requested case/claim status-axis transition is invalid."""

    def __init__(self, message: str, *, code: str = "invalid_transition"):
        self.message = message
        self.code = code
        super().__init__(message)


class EmiratesIdValidationError(Exception):
    """Raised when a value doesn't match the UAE Emirates ID format (784-YYYY-NNNNNNN-N)."""

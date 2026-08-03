class EligibilityServiceError(Exception):
    """Base exception for normalized Eligibility Agent failures."""


class PayerAdapterConfigurationError(EligibilityServiceError):
    """Raised when a payer adapter cannot be configured."""

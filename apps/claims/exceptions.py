"""Domain exceptions for the Claims module (ALP-71 / ALP-72)."""


class ClaimsError(Exception):
    """Base claims domain error."""

    default_code = "claims_error"

    def __init__(self, message: str, *, code: str | None = None):
        super().__init__(message)
        self.code = code or self.default_code
        self.message = message


class InvalidClaimTransition(ClaimsError):
    default_code = "invalid_claim_transition"


class ClaimAssemblyError(ClaimsError):
    default_code = "claim_assembly_error"


class EmiratesIdValidationError(ClaimsError):
    default_code = "invalid_emirates_id"

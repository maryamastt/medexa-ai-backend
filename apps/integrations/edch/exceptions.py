"""EDCH adapter errors (WP-42). Never include secret material in messages."""


class EdchError(Exception):
    """Base class for EDCH / DHPO adapter failures."""


class EdchConfigurationError(EdchError):
    """Missing or invalid adapter configuration (endpoints, env, templates)."""


class EdchCredentialError(EdchError):
    """Credentials could not be loaded or are incomplete (no secret values)."""


class EdchAuthError(EdchError):
    """Authentication / session establishment failed."""


class EdchSenderIdError(EdchError):
    """
    Facility SenderID (DHA eClaimLink license) missing or not usable.

    SOW/BRVR: SenderID must be provisioned and on the allowed-license list
    (ECL-VR-052 / ECL-VR-056).
    """


class EdchConnectivityError(EdchError):
    """Health / connectivity probe against EDCH failed."""


class EdchRoutingError(EdchError):
    """
    Payer/TPA cannot be resolved for an outbound transaction.

    SOW WP-43: PayerID/ReceiverID routing obeys the TPA-as-receiver rule
    (BRVR ECL-VR-095 / ECL-VR-155). Unroutable requests are rejected
    before dispatch.
    """


class EdchEligibilityError(EdchError):
    """Outbound eligibility enquiry is malformed or missing required fields."""


class EdchClaimSubmissionError(EdchError):
    """
    Claim.Submission XML could not be generated (WP-45).

    Structural / arithmetic blockers cite ECL-VR ids so WP-52 can reuse the
    same diagnostics. The payload is never signed or dispatched from here.
    """

    def __init__(self, message: str, *, ecl_vr_id: str | None = None):
        super().__init__(message)
        self.ecl_vr_id = ecl_vr_id


class EdchScrubBlockedError(EdchError):
    """
    WP-52 BRVR blockers — payload must not be signed or dispatched.

    Maps to API Spec SCRUB_BLOCKED (422).
    """

    def __init__(self, message: str, *, findings: list | None = None):
        super().__init__(message)
        self.findings = findings or []


class EdchSigningError(EdchError):
    """PKI / KMS signing or verification failed (WP-50). Never includes key material."""


class EdchTransportError(EdchError):
    """
    SOAP/HTTP dispatch or poll failed (WP-49).

    Distinct from translation/validation errors (EdchClaimSubmissionError,
    EdchEligibilityError, BRVR). Never includes credentials or PHI XML.
    """


class EdchWebhookAuthError(EdchTransportError):
    """Inbound webhook signature / tenant resolution failed."""


class EdchInboundError(EdchError):
    """
    Inbound EDCH payload could not be translated (WP-46/47/48).

    Distinct from transport failures. Never silently attaches to the wrong case.
    """

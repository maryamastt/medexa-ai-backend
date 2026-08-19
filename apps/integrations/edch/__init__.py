"""
Group E — EDCH / DHPO adapter (WP-42 … WP-52).

WP-42 exposes authenticated connectivity primitives. Downstream work packages
(WP-43+) must obtain sessions only through this package — nothing else in the
platform speaks EDCH/DHPO transport or holds facility credentials.
"""

from apps.integrations.edch.auth import EdchAuthClient, EdchSession
from apps.integrations.edch.brvr.engine import BrvrFinding, BrvrResult, validate_xml
from apps.integrations.edch.brvr.gate import infer_transaction_type, require_brvr_pass
from apps.integrations.edch.brvr.importer import import_brvr_register
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.credentials import (
    CredentialProvider,
    EdchCredentials,
    SecretsManagerCredentialProvider,
    get_credential_provider,
)
from apps.integrations.edch.exceptions import (
    EdchAuthError,
    EdchClaimSubmissionError,
    EdchConfigurationError,
    EdchConnectivityError,
    EdchCredentialError,
    EdchEligibilityError,
    EdchError,
    EdchInboundError,
    EdchRoutingError,
    EdchScrubBlockedError,
    EdchSenderIdError,
    EdchSigningError,
    EdchTransportError,
    EdchWebhookAuthError,
)
from apps.integrations.edch.signing.pki import SignedXml, sign_xml, verify_xml
from apps.integrations.edch.transport.poller import poll_new_transactions
from apps.integrations.edch.transport.queues import enqueue_outbound
from apps.integrations.edch.transport.soap_client import (
    SoapEligibilityTransport,
    TransportAck,
    dispatch_xml,
)
from apps.integrations.edch.transport.webhooks import handle_webhook
from apps.integrations.edch.inbound.claim_response import (
    ClaimResponseApplyResult,
    apply_claim_response,
    apply_claim_response_inbound,
    apply_claim_response_timeout,
)
from apps.integrations.edch.inbound.eligibility import (
    EligibilityApplyResult,
    apply_eligibility_inbound,
    apply_eligibility_response,
    apply_eligibility_timeout,
)
from apps.integrations.edch.outbound.claim_submission import (
    ClaimSubmissionRenderResult,
    generate_claim_submission,
    submit_claim_submission,
)
from apps.integrations.edch.outbound.eligibility import (
    EligibilityDispatchResult,
    submit_eligibility,
    submit_eligibility_from_fhir,
)
from apps.integrations.edch.inbound.remittance import (
    RemittanceApplyResult,
    apply_remittance_advice,
    apply_remittance_inbound,
)
from apps.integrations.edch.outbound.prior_request import (
    PriorRequestDispatchResult,
    generate_prior_request,
    submit_prior_request,
)
from apps.integrations.edch.retry import (
    classify_edch_error,
    is_transient,
    sweep_stuck_correlations,
)

__all__ = [
    "BrvrFinding",
    "BrvrResult",
    "CredentialProvider",
    "EdchAuthClient",
    "EdchAuthError",
    "EdchClaimSubmissionError",
    "EdchClient",
    "EdchConfigurationError",
    "EdchConnectivityError",
    "EdchCredentialError",
    "EdchCredentials",
    "EdchEligibilityError",
    "EdchError",
    "EdchInboundError",
    "EdchRoutingError",
    "EdchScrubBlockedError",
    "EdchSenderIdError",
    "EdchSigningError",
    "EdchTransportError",
    "EdchWebhookAuthError",
    "EdchSession",
    "EdchSettings",
    "EligibilityDispatchResult",
    "EligibilityApplyResult",
    "ClaimResponseApplyResult",
    "RemittanceApplyResult",
    "PriorRequestDispatchResult",
    "ClaimSubmissionRenderResult",
    "SecretsManagerCredentialProvider",
    "SignedXml",
    "get_credential_provider",
    "get_edch_settings",
    "generate_claim_submission",
    "submit_claim_submission",
    "generate_prior_request",
    "import_brvr_register",
    "sign_xml",
    "submit_eligibility",
    "submit_eligibility_from_fhir",
    "submit_prior_request",
    "classify_edch_error",
    "is_transient",
    "sweep_stuck_correlations",
    "apply_eligibility_inbound",
    "apply_eligibility_response",
    "apply_eligibility_timeout",
    "apply_claim_response",
    "apply_claim_response_inbound",
    "apply_claim_response_timeout",
    "apply_remittance_advice",
    "apply_remittance_inbound",
    "validate_xml",
    "require_brvr_pass",
    "infer_transaction_type",
    "verify_xml",
    "SoapEligibilityTransport",
    "TransportAck",
    "dispatch_xml",
    "enqueue_outbound",
    "handle_webhook",
    "poll_new_transactions",
]

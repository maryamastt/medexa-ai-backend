"""
EDCH client façade (WP-42).

Frozen entry points for downstream work packages:
``authenticate``, ``get_session``, ``health_check``.
"""

from __future__ import annotations

import logging
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from apps.integrations.edch.auth import EdchAuthClient, EdchSession
from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.credentials import CredentialProvider, get_credential_provider
from apps.integrations.edch.exceptions import EdchConnectivityError

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class EdchHealthResult:
    ok: bool
    tenant_id: str
    sender_id: str
    environment: str
    base_url: str
    detail: str

    def __repr__(self) -> str:
        return (
            f"EdchHealthResult(ok={self.ok}, tenant_id={self.tenant_id!r}, "
            f"sender_id={self.sender_id!r}, environment={self.environment!r}, "
            f"detail={self.detail!r})"
        )


class EdchClient:
    """
    High-level WP-42 client.

    Downstream WPs should depend on this (or ``EdchAuthClient``) rather than
    opening their own Secrets Manager / network paths.
    """

    def __init__(
        self,
        *,
        edch_settings: EdchSettings | None = None,
        credential_provider: CredentialProvider | None = None,
        auth_client: EdchAuthClient | None = None,
        urlopen: Any | None = None,
    ):
        self.settings = edch_settings or get_edch_settings()
        self._credentials = credential_provider or get_credential_provider(self.settings)
        self.auth = auth_client or EdchAuthClient(
            edch_settings=self.settings,
            credential_provider=self._credentials,
        )
        self._urlopen = urlopen or urllib.request.urlopen

    def authenticate(self, tenant_id: str | UUID) -> EdchSession:
        return self.auth.authenticate(tenant_id)

    def get_session(self, tenant_id: str | UUID) -> EdchSession:
        return self.auth.get_session(tenant_id)

    def submit_eligibility(self, check, *, transport=None):
        """WP-43 — translate and queue/dispatch an eligibility enquiry."""
        from apps.integrations.edch.outbound.eligibility import submit_eligibility

        return submit_eligibility(check, client=self, transport=transport)

    def generate_claim_submission(self, case, *, submission=None, persist=True):
        """WP-45 — render Claim.Submission XML (BRVR-gated)."""
        from apps.integrations.edch.outbound.claim_submission import (
            generate_claim_submission,
        )

        return generate_claim_submission(
            case, client=self, submission=submission, persist=persist
        )

    def submit_claim_submission(self, case, *, submission=None, dispatch=False):
        """WP-45 — BRVR → persist → correlate → optional sign/upload."""
        from apps.integrations.edch.outbound.claim_submission import (
            submit_claim_submission,
        )

        return submit_claim_submission(
            case, client=self, submission=submission, dispatch=dispatch
        )

    def validate_brvr(self, xml_bytes: bytes, *, transaction_type: str | None = None):
        """WP-52 — inspect BRVR findings (does not raise)."""
        from apps.common.enums import EclaimTransactionType
        from apps.integrations.edch.brvr.engine import validate_xml

        return validate_xml(
            xml_bytes,
            transaction_type=transaction_type
            or EclaimTransactionType.CLAIM_SUBMISSION,
        )

    def require_brvr(self, xml_bytes: bytes, **kwargs):
        """WP-52 — block outbound XML that has BRVR blockers."""
        from apps.integrations.edch.brvr.gate import require_brvr_pass

        return require_brvr_pass(xml_bytes, **kwargs)

    def sign_xml(
        self,
        xml_bytes: bytes,
        *,
        tenant_id,
        signer=None,
        identity=None,
        eclaim_payload=None,
        skip_brvr=False,
    ):
        """WP-50 — PKI-sign outbound XML (BRVR-gated unless skip_brvr)."""
        from apps.integrations.edch.signing.pki import sign_xml

        return sign_xml(
            xml_bytes,
            tenant_id=tenant_id,
            signer=signer,
            identity=identity,
            eclaim_payload=eclaim_payload,
            skip_brvr=skip_brvr,
        )

    def verify_xml(self, xml_bytes: bytes, *, tenant_id=None, signer=None, identity=None):
        """WP-50 — verify DigitalSignature (Medexa-signed or EDCH-signed)."""
        from apps.integrations.edch.signing.pki import verify_xml

        return verify_xml(
            xml_bytes,
            tenant_id=tenant_id,
            signer=signer,
            identity=identity,
        )

    def dispatch_xml(self, xml_bytes: bytes, *, tenant_id, purpose=None, **kwargs):
        """WP-49 — SOAP UploadTransaction for signed XML."""
        from apps.integrations.edch.models import EdchCorrelationPurpose
        from apps.integrations.edch.transport.soap_client import dispatch_xml

        return dispatch_xml(
            xml_bytes,
            tenant_id=tenant_id,
            purpose=purpose or EdchCorrelationPurpose.CLAIM_SUBMISSION,
            client=self,
            **kwargs,
        )

    def poll(self, tenant_id, *, http=None, mark_downloaded=True):
        """WP-49 — GetNewTransactions → Download if needed → inbound store."""
        from apps.integrations.edch.transport.poller import poll_new_transactions

        return poll_new_transactions(
            tenant_id, client=self, http=http, mark_downloaded=mark_downloaded
        )

    def search(
        self,
        tenant_id,
        *,
        from_date=None,
        to_date=None,
        transaction_id="",
        transaction_type="",
        http=None,
        mark_downloaded=True,
    ):
        """WP-49 — SearchTransactions → Download if needed → inbound store."""
        from apps.integrations.edch.transport.poller import search_transactions_and_ingest

        return search_transactions_and_ingest(
            tenant_id,
            from_date=from_date,
            to_date=to_date,
            transaction_id=transaction_id,
            transaction_type=transaction_type,
            client=self,
            http=http,
            mark_downloaded=mark_downloaded,
        )

    def search_remittances(self, tenant_id, *, lookback_days=None, http=None, mark_downloaded=True):
        """WP-49 — Remittance.Advice Search over EDCH_RA_POLL_LOOKBACK_DAYS."""
        from apps.integrations.edch.transport.poller import search_remittances_lookback

        return search_remittances_lookback(
            tenant_id,
            lookback_days=lookback_days,
            client=self,
            http=http,
            mark_downloaded=mark_downloaded,
        )

    def enqueue_outbound(self, xml_bytes: bytes, *, tenant_id, purpose=None, **kwargs):
        """WP-49 — per-purpose SQS/Celery queue, or inline SOAP upload."""
        from apps.integrations.edch.models import EdchCorrelationPurpose
        from apps.integrations.edch.transport.queues import enqueue_outbound

        return enqueue_outbound(
            xml_bytes,
            tenant_id=tenant_id,
            purpose=purpose or EdchCorrelationPurpose.CLAIM_SUBMISSION,
            client=self,
            **kwargs,
        )

    def apply_eligibility_response(self, body, *, tenant_id, inbound=None, correlation_id=None):
        """WP-46 — EDCH eligibility response → EligibilityCheck."""
        from apps.integrations.edch.inbound.eligibility import apply_eligibility_response

        return apply_eligibility_response(
            body,
            tenant_id=tenant_id,
            inbound=inbound,
            correlation_id=correlation_id,
        )

    def apply_eligibility_timeout(self, *, tenant_id, correlation_id, **kwargs):
        """WP-46 — timeout stays pending/retry, not Failed."""
        from apps.integrations.edch.inbound.eligibility import apply_eligibility_timeout

        return apply_eligibility_timeout(
            tenant_id=tenant_id, correlation_id=correlation_id, **kwargs
        )

    def apply_claim_response(self, body, *, tenant_id, inbound=None, correlation_id=None):
        """WP-47 — EDCH Prior.Authorization → AuthorizationRequest / ClaimResponse."""
        from apps.integrations.edch.inbound.claim_response import apply_claim_response

        return apply_claim_response(
            body,
            tenant_id=tenant_id,
            inbound=inbound,
            correlation_id=correlation_id,
        )

    def apply_claim_response_timeout(self, *, tenant_id, correlation_id, **kwargs):
        """WP-47 — timeout stays pending/retry, not Denied."""
        from apps.integrations.edch.inbound.claim_response import apply_claim_response_timeout

        return apply_claim_response_timeout(
            tenant_id=tenant_id, correlation_id=correlation_id, **kwargs
        )

    def apply_remittance_advice(self, body, *, tenant_id, inbound=None, message_id=None, **kwargs):
        """WP-48 — Remittance.Advice → remittance / remit_line."""
        from apps.integrations.edch.inbound.remittance import apply_remittance_advice

        return apply_remittance_advice(
            body,
            tenant_id=tenant_id,
            inbound=inbound,
            message_id=message_id,
            **kwargs,
        )

    def submit_prior_request(self, case, *, dispatch=False):
        """WP-44 — Prior.Request XML for a pre-auth case."""
        from apps.integrations.edch.outbound.prior_request import submit_prior_request

        return submit_prior_request(case, client=self, dispatch=dispatch)

    def health_check(self, tenant_id: str | UUID) -> EdchHealthResult:
        """
        Non-PHI connectivity probe.

        Always verifies credentials + SenderID resolution. If
        ``EDCH_HEALTH_PATH`` is configured, also issues a GET to
        ``base_url + health_path`` with SenderID headers (no password logged).
        """
        session = self.get_session(tenant_id)
        detail = "credentials_and_sender_id_ok"
        path = (self.settings.health_path or "").strip()
        if path:
            url = f"{self.settings.base_url}/{path.lstrip('/')}"
            request = urllib.request.Request(
                url,
                headers=session.authorization_headers(),
                method="GET",
            )
            timeout = (
                self.settings.connect_timeout_seconds,
                self.settings.read_timeout_seconds,
            )
            try:
                with self._urlopen(request, timeout=timeout) as response:
                    status = getattr(response, "status", None) or response.getcode()
                    if int(status) >= 400:
                        raise EdchConnectivityError(
                            f"EDCH health probe returned HTTP {status}."
                        )
                    detail = f"probe_ok:{status}"
            except EdchConnectivityError:
                raise
            except urllib.error.HTTPError as exc:
                raise EdchConnectivityError(
                    f"EDCH health probe returned HTTP {exc.code}."
                ) from None
            except Exception:
                logger.warning(
                    "EDCH health probe failed",
                    extra={
                        "tenant_id": session.tenant_id,
                        "sender_id": session.sender_id,
                        "base_url": self.settings.base_url,
                    },
                )
                raise EdchConnectivityError(
                    "EDCH health probe failed; check network path and endpoint."
                ) from None

        return EdchHealthResult(
            ok=True,
            tenant_id=session.tenant_id,
            sender_id=session.sender_id,
            environment=session.environment,
            base_url=session.base_url,
            detail=detail,
        )

"""KMS and local RSA signers (WP-50). Private keys never leave KMS in production."""

from __future__ import annotations

import logging
from typing import Any, Protocol

from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.exceptions import EdchSigningError

logger = logging.getLogger(__name__)


class DigestSigner(Protocol):
    def sign_digest(self, key_id: str, digest: bytes) -> bytes: ...

    def verify_digest(self, key_id: str, digest: bytes, signature: bytes) -> bool: ...


class KmsDigestSigner:
    """AWS KMS Sign/Verify with MessageType=DIGEST. The private key never exported."""

    def __init__(self, client: Any | None = None, *, algorithm: str | None = None):
        self._client = client
        self._algorithm = algorithm or get_edch_settings().signing_algorithm
        self._region = get_edch_settings().aws_region

    def _kms(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            import boto3
        except ImportError as exc:
            raise EdchSigningError(
                "boto3 is required for KMS signing (EDCH_SIGNING_MODE=kms)."
            ) from exc
        self._client = boto3.client("kms", region_name=self._region)
        return self._client

    def sign_digest(self, key_id: str, digest: bytes) -> bytes:
        if len(digest) != 32:
            raise EdchSigningError("KMS digest must be SHA-256 (32 bytes).")
        try:
            response = self._kms().sign(
                KeyId=key_id,
                Message=digest,
                MessageType="DIGEST",
                SigningAlgorithm=self._algorithm,
            )
        except EdchSigningError:
            raise
        except Exception:
            logger.warning("KMS sign failed", extra={"key_id": key_id})
            raise EdchSigningError("KMS signing failed.") from None
        signature = response.get("Signature")
        if not signature:
            raise EdchSigningError("KMS signing returned an empty signature.")
        return bytes(signature)

    def verify_digest(self, key_id: str, digest: bytes, signature: bytes) -> bool:
        try:
            response = self._kms().verify(
                KeyId=key_id,
                Message=digest,
                MessageType="DIGEST",
                Signature=signature,
                SigningAlgorithm=self._algorithm,
            )
        except Exception:
            logger.warning("KMS verify failed", extra={"key_id": key_id})
            return False
        return bool(response.get("SignatureValid"))


class LocalRsaSigner:
    """
    Test/dev signer. Holds an in-memory RSA key — never log or persist it.
    Forbidden in PRODUCTION by EdchSettings.
    """

    def __init__(self, keys: dict[str, Any] | None = None):
        self._keys = keys or {}

    def __repr__(self) -> str:
        return f"LocalRsaSigner(key_ids={list(self._keys)})"

    def add_key(self, key_id: str, private_key) -> None:
        self._keys[key_id] = private_key

    def sign_digest(self, key_id: str, digest: bytes) -> bytes:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        from cryptography.hazmat.primitives.asymmetric.utils import Prehashed

        key = self._keys.get(key_id)
        if key is None:
            raise EdchSigningError(f"No local signing key for {key_id!r}.")
        return key.sign(
            digest,
            padding.PKCS1v15(),
            Prehashed(hashes.SHA256()),
        )

    def verify_digest(self, key_id: str, digest: bytes, signature: bytes) -> bool:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        from cryptography.hazmat.primitives.asymmetric.utils import Prehashed

        key = self._keys.get(key_id)
        if key is None:
            return False
        try:
            key.public_key().verify(
                signature,
                digest,
                padding.PKCS1v15(),
                Prehashed(hashes.SHA256()),
            )
            return True
        except InvalidSignature:
            return False


def generate_local_rsa_key():
    from cryptography.hazmat.primitives.asymmetric import rsa

    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def get_signer(
    edch_settings: EdchSettings | None = None,
    *,
    kms_client: Any | None = None,
    local_signer: LocalRsaSigner | None = None,
    for_verify: bool = False,
) -> DigestSigner:
    cfg = edch_settings or get_edch_settings()
    if cfg.signing_mode == "local":
        if local_signer is not None:
            return local_signer
        if cfg.local_signing_keys_dir:
            from apps.integrations.edch.signing.local_keys import local_signer_from_directory

            return local_signer_from_directory(cfg.local_signing_keys_dir)
        return LocalRsaSigner()
    if cfg.signing_mode == "edch_signs" and not for_verify:
        raise EdchSigningError(
            "EDCH_SIGNING_MODE=edch_signs: Medexa does not sign; verify only "
            "(confirm-with-EDCH custody)."
        )
    return KmsDigestSigner(client=kms_client, algorithm=cfg.signing_algorithm)

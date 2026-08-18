"""
Application-level envelope encryption for PHI columns (*_enc).

Uses Fernet (AES-128-CBC + HMAC) keyed from ENCRYPTION_KEY / DJANGO_SECRET_KEY.
Deterministic HMAC hashes support lookup/dedup without decryption.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os

from cryptography.fernet import Fernet, InvalidToken


def _fernet() -> Fernet:
    raw = os.getenv("ENCRYPTION_KEY")
    if not raw:
        try:
            from django.conf import settings

            raw = getattr(settings, "SECRET_KEY", None) or "dev"
        except Exception:
            raw = "dev"
    digest = hashlib.sha256(raw.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _hmac_key() -> bytes:
    raw = os.getenv("HMAC_KEY")
    if not raw:
        try:
            from django.conf import settings

            raw = getattr(settings, "SECRET_KEY", None) or "dev"
        except Exception:
            raw = "dev"
    return hashlib.sha256(f"hmac:{raw}".encode("utf-8")).digest()


def encrypt(plaintext: str | None) -> bytes | None:
    if plaintext is None or plaintext == "":
        return None
    return _fernet().encrypt(plaintext.encode("utf-8"))


def decrypt(ciphertext: bytes | None) -> str | None:
    if ciphertext is None or ciphertext == b"":
        return None
    try:
        if isinstance(ciphertext, memoryview):
            ciphertext = bytes(ciphertext)
        return _fernet().decrypt(ciphertext).decode("utf-8")
    except Exception:
        return None


def hash_value(plaintext: str | None) -> str:
    """Deterministic keyed hash for UNIQUE / lookup without decryption."""
    if plaintext is None:
        plaintext = ""
    return hmac.new(_hmac_key(), plaintext.encode("utf-8"), hashlib.sha256).hexdigest()

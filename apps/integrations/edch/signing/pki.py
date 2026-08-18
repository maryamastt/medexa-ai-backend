"""
WP-50 — attach / verify the eClaim DigitalSignature element.

Signs SHA-256 of a canonical unsigned envelope via KMS (or a local test
signer). The private key never appears in XML, logs, or identity storage.
"""

from __future__ import annotations

import base64
import hashlib
import logging
from dataclasses import dataclass
from uuid import UUID
from xml.etree import ElementTree as ET

from apps.claim_submission.models import EclaimPayload
from apps.common.enums import AuditAction
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import EdchSigningError
from apps.integrations.edch.signing.certificate_registry import (
    SigningIdentity,
    resolve_signing_identity,
)
from apps.integrations.edch.signing.kms_client import DigestSigner, get_signer
from apps.integrations.edch.xml.claim_submission_builder import _serialize_single_xml

logger = logging.getLogger(__name__)

XSI = "http://www.w3.org/2001/XMLSchema-instance"


@dataclass(slots=True)
class SignedXml:
    xml_bytes: bytes
    digest_hex: str
    signature_ref: str
    certificate_cn: str
    key_id: str
    sender_id: str
    signed_by: str  # "medexa" | "edch"
    expiring: bool = False

    def __repr__(self) -> str:
        return (
            f"SignedXml(sender_id={self.sender_id!r}, certificate_cn={self.certificate_cn!r}, "
            f"key_id={self.key_id!r}, signed_by={self.signed_by!r}, "
            f"signature_ref={self.signature_ref!r}, bytes={len(self.xml_bytes)})"
        )


def _strip_whitespace(element: ET.Element) -> None:
    """Drop indent-only text so hash is independent of pretty-print."""
    if element.text is not None and not element.text.strip():
        element.text = None
    if element.tail is not None and not element.tail.strip():
        element.tail = None
    for child in element:
        _strip_whitespace(child)


def canonicalize_unsigned(xml_bytes: bytes) -> bytes:
    """Payload that is hashed — DigitalSignature stripped, stable serialization."""
    root = ET.fromstring(xml_bytes)
    for child in list(root.findall("DigitalSignature")):
        root.remove(child)
    _strip_whitespace(root)
    return ET.tostring(root, encoding="utf-8")


def _digest(canonical: bytes) -> bytes:
    return hashlib.sha256(canonical).digest()


def _audit(action: str, tenant_id: str, detail: str) -> None:
    try:
        from apps.accounts.models import Tenant
        from apps.audit.services import log_event

        tenant = Tenant.objects.filter(pk=tenant_id).first()
        if tenant is None:
            return
        log_event(action=action, tenant=tenant, actor="edch-adapter", detail=detail)
    except Exception:
        logger.info("PKI audit: %s", detail)


def sign_xml(
    xml_bytes: bytes,
    *,
    tenant_id: str | UUID,
    signer: DigestSigner | None = None,
    identity: SigningIdentity | None = None,
    eclaim_payload: EclaimPayload | None = None,
    skip_brvr: bool = False,
) -> SignedXml:
    """
    Attach ``DigitalSignature`` (PKI CN + sha256 signature).

    WP-52 gates the unsigned envelope first (unless ``skip_brvr``).
    ``edch_signs`` mode does not apply a local signature — it records custody
    and returns the unsigned payload for EDCH to sign (verify later).
    """
    if not skip_brvr:
        from apps.integrations.edch.brvr.gate import require_brvr_pass

        require_brvr_pass(xml_bytes)

    cfg = get_edch_settings()
    root_probe = ET.fromstring(xml_bytes)
    root_tag = root_probe.tag.split("}", 1)[-1]
    payload_sender = (root_probe.findtext("Header/SenderID") or "").strip()
    ident = identity or resolve_signing_identity(
        tenant_id, expected_sender_id=payload_sender or None
    )
    expiring = ident.is_expiring()
    if expiring:
        logger.warning(
            "Signing certificate nearing expiry",
            extra={
                "sender_id": ident.sender_id,
                "expires_at": ident.expires_at.isoformat() if ident.expires_at else None,
            },
        )

    if cfg.signing_mode == "edch_signs":
        digest_hex = _digest(canonicalize_unsigned(xml_bytes)).hex()
        _audit(
            AuditAction.PKI_KEY_ACCESS,
            ident.tenant_id,
            f"EDCH custody signing; txn={root_tag}; sender={ident.sender_id}; "
            f"key_id={ident.key_id}; digest={digest_hex[:16]}",
        )
        return SignedXml(
            xml_bytes=xml_bytes,
            digest_hex=digest_hex,
            signature_ref="edch-custody",
            certificate_cn=ident.certificate_cn,
            key_id=ident.key_id,
            sender_id=ident.sender_id,
            signed_by="edch",
            expiring=expiring,
        )

    signer = signer or get_signer(cfg)
    canonical = canonicalize_unsigned(xml_bytes)
    digest = _digest(canonical)
    signature = signer.sign_digest(ident.key_id, digest)
    signed_bytes = _attach_signature(
        xml_bytes,
        certificate_cn=ident.certificate_cn,
        digest_hex=digest.hex(),
        signature=signature,
        key_id=ident.key_id,
    )
    if not signer.verify_digest(ident.key_id, digest, signature):
        raise EdchSigningError("Signature did not verify after signing.")

    ref = f"sha256:{digest.hex()[:16]}"
    if eclaim_payload is not None:
        eclaim_payload.signature_ref = ref
        eclaim_payload.save(update_fields=["signature_ref", "updated_at"])

    _audit(
        AuditAction.PKI_SIGNED,
        ident.tenant_id,
        f"Signed {root_tag} sender={ident.sender_id} cn={ident.certificate_cn} "
        f"key_id={ident.key_id} digest={digest.hex()} ref={ref}",
    )
    _audit(
        AuditAction.PKI_KEY_ACCESS,
        ident.tenant_id,
        f"KMS sign key_id={ident.key_id} sender={ident.sender_id} digest={digest.hex()[:16]}",
    )
    return SignedXml(
        xml_bytes=signed_bytes,
        digest_hex=digest.hex(),
        signature_ref=ref,
        certificate_cn=ident.certificate_cn,
        key_id=ident.key_id,
        sender_id=ident.sender_id,
        signed_by="medexa",
        expiring=expiring,
    )


def verify_xml(
    xml_bytes: bytes,
    *,
    tenant_id: str | UUID | None = None,
    signer: DigestSigner | None = None,
    identity: SigningIdentity | None = None,
) -> bool:
    """Verify DigitalSignature. Works for Medexa-signed and EDCH-signed payloads."""
    root = ET.fromstring(xml_bytes)
    ds = root.find("DigitalSignature")
    if ds is None:
        raise EdchSigningError("XML has no DigitalSignature element.")
    value_el = ds.find("Value")
    if value_el is None or not (value_el.text or "").strip():
        raise EdchSigningError("DigitalSignature.Value is missing.")
    signature = base64.b64decode(value_el.text.strip())
    canonical = canonicalize_unsigned(xml_bytes)
    digest = _digest(canonical)
    stored = (ds.findtext("Digest") or "").strip()
    if stored and stored != digest.hex():
        return False

    cfg = get_edch_settings()
    ident = identity
    if ident is None and tenant_id is not None:
        ident = resolve_signing_identity(tenant_id)
    key_id = (ds.findtext("KeyId") or (ident.key_id if ident else "")).strip()
    if not key_id:
        raise EdchSigningError("Cannot verify signature: no KeyId / signing identity.")
    verifier = signer or get_signer(cfg, for_verify=True)
    return verifier.verify_digest(key_id, digest, signature)


def _attach_signature(
    xml_bytes: bytes,
    *,
    certificate_cn: str,
    digest_hex: str,
    signature: bytes,
    key_id: str,
) -> bytes:
    root = ET.fromstring(xml_bytes)
    for child in list(root.findall("DigitalSignature")):
        root.remove(child)
    ds = ET.SubElement(root, "DigitalSignature")
    pki = ET.SubElement(ds, "PKI")
    pki.text = certificate_cn
    alg = ET.SubElement(ds, "Algorithm")
    alg.text = "sha256"
    digest_el = ET.SubElement(ds, "Digest")
    digest_el.text = digest_hex
    val = ET.SubElement(ds, "Value")
    val.text = base64.b64encode(signature).decode("ascii")
    kid = ET.SubElement(ds, "KeyId")
    kid.text = key_id
    if root.get(f"{{{XSI}}}noNamespaceSchemaLocation") is None:
        root.set(f"{{{XSI}}}noNamespaceSchemaLocation", "ClaimSubmission.xsd")
    return _serialize_single_xml(root)

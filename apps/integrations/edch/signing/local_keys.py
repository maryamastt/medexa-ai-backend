"""
Local/dev PKI material (WP-50 mock).

Private keys live only as `{slug}.key.pem` files on disk — never on Tenant
settings, never in logs. Production must use KMS (`EDCH_SIGNING_MODE=kms`).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.x509.oid import NameOID

from apps.integrations.edch.exceptions import EdchSigningError
from apps.integrations.edch.signing.kms_client import LocalRsaSigner, generate_local_rsa_key

DEMO_TENANT_SLUG = "edch-mock"
DEMO_TENANT_NAME = "EDCH Mock Facility"
DEMO_FACILITY_LICENSE = "DHA-LIC-MOCK"


def key_id_for_slug(slug: str) -> str:
    return f"local:{slug}"


def key_path(directory: str | Path, slug: str) -> Path:
    return Path(directory) / f"{slug}.key.pem"


def cert_path(directory: str | Path, slug: str) -> Path:
    return Path(directory) / f"{slug}.cert.pem"


def issue_mock_certificate(private_key, *, common_name: str, days: int = 365) -> str:
    """Self-signed public cert PEM (no private key)."""
    subject = issuer = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, common_name)]
    )
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=days))
        .sign(private_key, hashes.SHA256())
    )
    return cert.public_bytes(serialization.Encoding.PEM).decode("ascii")


def write_private_key(path: Path, private_key) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    path.write_bytes(pem)
    try:
        path.chmod(0o600)
    except OSError:
        pass


def load_private_key(path: Path):
    data = path.read_bytes()
    if b"PRIVATE KEY" not in data:
        raise EdchSigningError(f"Expected a private key PEM at {path.name}.")
    return serialization.load_pem_private_key(data, password=None)


def save_mock_keypair(
    directory: str | Path,
    slug: str,
    *,
    common_name: str,
    days: int = 365,
    force: bool = False,
):
    """Write `{slug}.key.pem` + `{slug}.cert.pem`. Returns (key, cert_pem, created)."""
    kpath = key_path(directory, slug)
    cpath = cert_path(directory, slug)
    created = False
    if kpath.exists() and not force:
        private_key = load_private_key(kpath)
    else:
        private_key = generate_local_rsa_key()
        write_private_key(kpath, private_key)
        created = True
    cert_pem = issue_mock_certificate(private_key, common_name=common_name, days=days)
    cpath.write_text(cert_pem, encoding="ascii")
    return private_key, cert_pem, created


def local_signer_from_directory(directory: str | Path) -> LocalRsaSigner:
    """Load every `{slug}.key.pem` as key_id `local:{slug}`."""
    signer = LocalRsaSigner()
    root = Path(directory)
    if not root.is_dir():
        return signer
    for path in sorted(root.glob("*.key.pem")):
        slug = path.name[: -len(".key.pem")]
        if not slug:
            continue
        try:
            signer.add_key(key_id_for_slug(slug), load_private_key(path))
        except Exception:
            continue
    return signer

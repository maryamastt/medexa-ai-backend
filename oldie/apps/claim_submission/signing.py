"""
WP-74 — PKI digital signing of the rendered `Claim.Submission` XML.

Per LLD §6.4 p.87 ("Generate & sign: map canonical FHIR -> DHPO
Claim.Submission XML (Chapter 4), then PKI-sign (KMS; Chapter 9) and set
DispositionFlag per environment"), §8.4 p.93 ("Sign & transmit. The payload
is PKI-signed (KMS, Chapter 9) and uploaded to EDCH..."), §8.8 p.94
("Signing & transport. Payloads are PKI-signed ... keys and credentials
never leave KMS/Secrets Manager"), and §9.5 p.96 ("Signing. Claim/pre-auth
payloads are PKI-signed via KMS-held keys (Chapter 8); signing keys are
never exported."). The API Spec's `Submission.signature` field (§5.7 p.60:
`{ signerLicenceId, signedAt, algorithm }` — "the KMS signature record (LLD
§8.8)") is exactly the shape `Signature` below produces.

**No KMS signing key is provisioned in this environment** — SOW WP-74 p.44
explicitly flags "who holds the signing key" as a confirm-with-EDCH open
item the four docs themselves leave unresolved (see
MOCK-DATA-LEDGER.md item #7). `sign_claim_submission_xml` is therefore a
documented mock/no-op signer, not a real cryptographic signature — it
implements the exact interface a real KMS-backed signer would (bytes in,
`Signature` out), so swapping one in later is a drop-in replacement, not a
rewrite. Kept in `apps/claim_submission` temporarily, same as
`scrub.py`/`xml_builder.py` — real home is `apps/integrations` (Group E)
once that adapter exists.

Persisting the result onto an `eclaim_payload` row (`signature_ref`, LLD
§3.3.7 p.34) is WP-75's job (submission/transmission), not this module's —
this stays a pure function: XML text in, a `Signature` value out.
"""
from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from datetime import datetime

from django.utils import timezone

# No real KMS key exists yet (see module docstring). A real signer would
# report the actual KMS algorithm (e.g. "RSASSA_PKCS1_V1_5_SHA_256"); this
# name makes the mock impossible to mistake for a real signature.
MOCK_SIGNING_ALGORITHM = "MOCK-UNSIGNED-SHA256"


@dataclass(frozen=True)
class Signature:
    """Mirrors API Spec §5.7 p.60 `Submission.signature`
    `{ signerLicenceId, signedAt, algorithm }`, plus `reference` — the
    opaque value `eclaim_payload.signature_ref` (LLD §3.3.7 p.34) stores
    ("Reference to the digital signature artefact"), mirroring how
    `eclaim_payload.xml_s3_key` references the XML body rather than storing
    it inline."""

    signer_licence_id: str
    signed_at: datetime
    algorithm: str
    reference: str


def sign_claim_submission_xml(xml_text: str, *, facility_license: str) -> Signature:
    """Sign (mock) the rendered `Claim.Submission` XML for one facility.

    A real KMS signer would call `kms:Sign` with the facility's asymmetric
    signing key (LLD §9.5: "signing keys are never exported" — only the
    resulting signature leaves KMS) and return that signature blob/ARN as
    the reference. This mock instead hashes the payload, so the result is
    still deterministic and verifiable in tests (same XML -> same
    reference) without pretending to be cryptographically meaningful.
    """
    if not xml_text:
        raise ValueError("Cannot sign empty XML content.")
    if not facility_license:
        # signerLicenceId (API Spec §5.7 p.60) is the facility DHA license —
        # the same tenant.facility_license xml_builder.py uses for
        # Header.SenderID/Claim.ProviderID (LLD §4.3.1 p.78).
        raise ValueError("A facility license (signerLicenceId) is required to sign a claim.")

    digest = hashlib.sha256(xml_text.encode("utf-8")).digest()
    reference = "mock-sig:" + base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")

    return Signature(
        signer_licence_id=facility_license,
        signed_at=timezone.now(),
        algorithm=MOCK_SIGNING_ALGORITHM,
        reference=reference,
    )

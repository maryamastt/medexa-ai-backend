"""
WP-75 — Submission to eClaimLink/DHPO via EDCH.

Per LLD §8.1 p.92 ("Anti-corruption adapter... nothing else in the platform
knows the eClaimLink XML schema, the SOAP operations, or the file
envelope"), §8.2 p.92 ("EDCH in front of DHPO. Traffic goes provider -> EDCH
-> DHPO -> payer"), §8.4 p.93 ("Sign & transmit. The payload is PKI-signed
(KMS, Chapter 9) and uploaded to EDCH via the DHPO UploadTransaction
operation using facility credentials... Acknowledge. The synchronous upload
response (accepted / schema-rejected) is captured..."), and §8.6 p.93
("Operations. The adapter wraps the standard DHPO web-service operations —
UploadTransaction, GetNewTransactions, SearchTransactions,
DownloadTransaction, SetTransactionDownloaded — behind a clean internal
interface; callers never see SOAP.").

**No live EDCH/DHPO connection exists in this environment** (no SOAP
endpoint, no facility credentials in Secrets Manager — see
MOCK-DATA-LEDGER.md item #8), so `upload_transaction` below is a documented
mock of exactly one of those six operations — `UploadTransaction` — behind
the same "bytes in, result out" interface a real SOAP client would
implement.

Only the ACCEPTED half of "accepted / schema-rejected" is implemented here.
A synchronous schema-rejection at upload time would, in a real adapter,
produce the same structured `RejectionReport` (API Spec §5.7 p.62-63,
`kind=SCHEMA`) that WP-77 (Rejection / Failed-Upload handling) is
responsible for building — that work package doesn't exist yet, so this
mock never returns a rejection; it always accepts. This is a documented
scope limitation, not a hidden assumption (MOCK-DATA-LEDGER.md item #8).

`poll_acknowledgement` below (WP-76) mocks the remaining three, *inbound*
operations behind one combined interface — LLD §8.5 p.93 ("Discover... via
`GetNewTransactions`/`SearchTransactions`... Download & mark... via
`DownloadTransaction` and confirmed with `SetTransactionDownloaded`") — since
real callers never see SOAP either way (§8.6 p.93). It always returns a
clean acknowledgement, matching the provided
`Clean Acknowledgement (Triggers Acknowledged state).json` fixture exactly
(`transactionReference`, `status`, `timestamp`, `errors: []`).

`poll_rejection` below (WP-77) mocks the same inbound operations for the
other DHPO outcome — a technical rejection / Failed-Upload — matching the
sibling `Failed-Upload Rejection (Triggers Rejected state & Correction
Loop).json` fixture exactly. Real DHPO traffic would arrive as *one or the
other* on the same inbound channel; this codebase keeps them as two
separate, deterministic mock functions (matching the "each mock function
is one fixed outcome" convention `upload_transaction`/`poll_acknowledgement`
already established) and lets the caller (`services.capture_acknowledgement`
vs `services.capture_rejection`) decide which one to invoke — a real
adapter would instead branch on DHPO's actual response.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime

from django.utils import timezone


@dataclass(frozen=True)
class UploadResult:
    """The synchronous `UploadTransaction` response LLD §8.4 p.93 describes
    ("accepted / schema-rejected... captured"). `transaction_reference` is
    the "stable transaction reference" LLD §8.7 p.93 says every upload
    carries, and what API Spec §5.7 p.60's `Submission.transactionReference`
    ("the stable reference the idempotent send is keyed on") refers to.
    """

    transaction_reference: str
    accepted: bool = True


class TransportUnavailable(Exception):
    """The (mocked) EDCH channel could not be reached. Maps to API Spec
    §5.7 p.62's `503 DEPENDENCY_UNAVAILABLE` — never raised by the mock
    itself (there's nothing to be unavailable), but the real SOAP client
    that eventually replaces it will raise this on a transport-level
    failure, so callers already handle it."""


def upload_transaction(xml_text: str) -> UploadResult:
    """Mock of DHPO's `UploadTransaction` SOAP operation (LLD §8.6 p.93) via
    EDCH. Synchronously "accepts" the payload and mints a fresh, unique
    transaction reference — standing in for the real SOAP round trip and
    DHPO-assigned reference until a live EDCH channel exists.
    """
    if not xml_text:
        raise ValueError("Cannot transmit empty XML content.")
    return UploadResult(transaction_reference=str(uuid.uuid4()), accepted=True)


@dataclass(frozen=True)
class AcknowledgementResult:
    """Mirrors the `Clean Acknowledgement (Triggers Acknowledged state).json`
    fixture field-for-field (`transactionReference`, `status`, `timestamp`,
    `errors`) — this *is* the DHPO acknowledgement payload shape, not a
    Medexa invention. `status` is DHPO's own value ("Acknowledged"), kept
    verbatim rather than pre-mapped to the DB `ClaimSubmissionStatus` enum,
    so the mapping decision stays visible at the one call site
    (`services.capture_acknowledgement`) rather than being silently baked in
    here."""

    transaction_reference: str
    status: str
    timestamp: datetime
    errors: list[str] = field(default_factory=list)


def poll_acknowledgement(transport_handle: str) -> AcknowledgementResult:
    """Mock of the combined inbound flow LLD §8.5 p.93 describes —
    `GetNewTransactions`/`SearchTransactions` (discover) +
    `DownloadTransaction` + `SetTransactionDownloaded` (download & mark) —
    behind one clean interface, since a real adapter would do the same
    three-operation dance to fetch exactly one waiting acknowledgement and
    this codebase has no live channel to poll.

    `transport_handle` is required — SOW §3.10 WP-76 p.44's "correlated on
    the transport handle / claim ID" — even though this mock does not look
    anything up by it (no queue of pending DHPO transactions exists in this
    environment, so it always synthesizes exactly one fresh, clean
    acknowledgement). It's the caller's `eclaim_payload.id` (str), the same
    "transport handle" substitution `ClaimSubmissionSerializer.
    get_transactionReference` already uses — neither `claim_submission` nor
    `eclaim_payload` has a column for DHPO's own raw upload transaction
    reference (checked LLD §3.3.7 p.34-35 directly; WP-75's `UploadResult.
    transaction_reference` is likewise never persisted, only audited), so
    this mock deliberately doesn't invent one to correlate on either — it
    reuses the one stable handle this codebase actually has.
    """
    if not transport_handle:
        raise ValueError("Cannot poll for an acknowledgement without a transport handle.")
    return AcknowledgementResult(
        transaction_reference=str(uuid.uuid4()),
        status="Acknowledged",
        timestamp=timezone.now(),
        errors=[],
    )


@dataclass(frozen=True)
class RejectionError:
    """One entry of the `Failed-Upload Rejection (...).json` fixture's
    `errors[]` array — DHPO's own wire shape (`ruleId`, `object`, `element`,
    `message`, `suggestedFix`), kept verbatim rather than pre-mapped to the
    API Spec §5.7 `ScrubFinding` shape (`field`/`requiredFix`) so that
    mapping decision, too, stays visible at the call site
    (`services.capture_rejection`)."""

    rule_id: str
    object: str
    element: str | None
    message: str
    suggested_fix: str


@dataclass(frozen=True)
class RejectionResult:
    """Mirrors `Failed-Upload Rejection (Triggers Rejected state &
    Correction Loop).json` field-for-field."""

    transaction_reference: str
    status: str
    timestamp: datetime
    errors: list[RejectionError]


def poll_rejection(transport_handle: str) -> RejectionResult:
    """Mock of the same combined inbound flow as `poll_acknowledgement`
    (LLD §8.5/§8.6), for the other outcome DHPO can return: a technical
    rejection / Failed-Upload (LLD §8.4 p.93's "accepted / schema-rejected";
    SOW §3.10 WP-77 p.45's "a rejection or Failed-Upload report rather than
    a positive acknowledgement").

    Always returns the one rejection the provided fixture describes — a
    BRVR business-rule violation (`ECL-VR-014`, Gross < PatientShare + Net)
    reported back by DHPO after the fact, distinct from WP-72's own
    *pre*-submission scrub catching the same rule locally. `SCHEMA`/
    `DUPLICATE`-kind rejections aren't simulated — no fixture describes
    them, and the four documents don't specify their wire shape either
    (MOCK-DATA-LEDGER.md).
    """
    if not transport_handle:
        raise ValueError("Cannot poll for a rejection without a transport handle.")
    return RejectionResult(
        transaction_reference=str(uuid.uuid4()),
        status="Rejected",
        timestamp=timezone.now(),
        errors=[
            RejectionError(
                rule_id="ECL-VR-014",
                object="Claim",
                element="Gross",
                message="Gross amount must be greater than or equal to PatientShare + Net.",
                suggested_fix="Recalculate Activity amounts so Gross >= PatientShare + Net.",
            )
        ],
    )

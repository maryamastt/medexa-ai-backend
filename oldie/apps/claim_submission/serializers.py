"""
API-facing shapes for Group H (WP-71...78).

Keeps the LLD relational `claim_submission.status` enum
(`Scrubbing|Submitted|Acknowledged|Rejected`) strictly separate from the API
Specification's submission-status vocabulary
(`DRAFT|SCRUB_FAILED|SUBMITTED|SUBMITTED_ACKNOWLEDGED|REJECTED|RESUBMITTED`,
API Spec §5.7 pp.60-63). The DB enum is the validated source of truth and is
never renamed to match the API — `map_db_status_to_api` is the one-way,
read-only view used at serialization time.
"""
from __future__ import annotations

from rest_framework import serializers

from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.scrub import MOCK_REGISTER_VERSION, map_db_severity_to_api
from apps.claim_submission.signing import MOCK_SIGNING_ALGORITHM
from apps.common.enums import ClaimSubmissionStatus, ResubmissionStatus, ScrubSeverity


def map_db_status_to_api(submission: ClaimSubmission) -> str:
    """DB `claim_submission.status` -> API `SubmissionStatus` (API Spec §5.7:
    "DRAFT · SCRUB_FAILED · SUBMITTED · SUBMITTED_ACKNOWLEDGED · REJECTED ·
    RESUBMITTED").

    - Scrubbing: DRAFT while clean/not-yet-scrubbed, SCRUB_FAILED once a
      Blocker-severity scrub_finding exists (WP-72).
    - Submitted / Acknowledged map straight across to SUBMITTED /
      SUBMITTED_ACKNOWLEDGED.
    - Rejected: `claim_submission.status` stays `Rejected` forever once a
      resubmission is lodged against it (WP-78 design — see
      `services._latest_resubmission`'s docstring); the *reported* status
      instead follows the latest `resubmission` row so a corrected claim
      that reaches a clean acknowledgement is seen as
      `SUBMITTED_ACKNOWLEDGED` again (SOW WP-78 p.45's postcondition: "it
      returns to Submitted and, on success, to Acknowledged"), not stuck
      showing `RESUBMITTED` forever. `RESUBMITTED` itself covers "a
      resubmission exists and is still in flight (or was rejected again and
      awaits another correction)" — the spec's `SubmissionStatus` enum has
      no separate "resubmission rejected again" value.
    """
    if submission.status == ClaimSubmissionStatus.SCRUBBING:
        has_blocker = submission.scrub_findings.filter(severity=ScrubSeverity.BLOCKER).exists()
        return "SCRUB_FAILED" if has_blocker else "DRAFT"
    if submission.status == ClaimSubmissionStatus.SUBMITTED:
        return "SUBMITTED"
    if submission.status == ClaimSubmissionStatus.ACKNOWLEDGED:
        return "SUBMITTED_ACKNOWLEDGED"
    if submission.status == ClaimSubmissionStatus.REJECTED:
        latest_resubmission = submission.resubmissions.order_by("-submitted_at").first()
        if latest_resubmission is None:
            return "REJECTED"
        if latest_resubmission.status == ResubmissionStatus.ACKNOWLEDGED:
            return "SUBMITTED_ACKNOWLEDGED"
        return "RESUBMITTED"
    return submission.status  # pragma: no cover - defensive, enum is exhaustive above


def _latest_eclaim_payload(submission: ClaimSubmission):
    return submission.eclaim_payloads.order_by("-generated_at").first()


class ClaimSubmissionSerializer(serializers.ModelSerializer):
    apiStatus = serializers.SerializerMethodField()
    transactionReference = serializers.SerializerMethodField()
    signature = serializers.SerializerMethodField()
    acknowledgedAt = serializers.SerializerMethodField()
    rejection = serializers.SerializerMethodField()

    class Meta:
        model = ClaimSubmission
        fields = (
            "id",
            "case",
            "claim_id",
            "payer",
            "tpa",
            "gross_aed",
            "patient_share_aed",
            "net_aed",
            "status",
            "apiStatus",
            "scrub_flags",
            "disposition_flag",
            "payment_reference",
            "submitted_at",
            "acknowledged_at",
            "acknowledgedAt",
            "transactionReference",
            "signature",
            "rejection",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields

    def get_apiStatus(self, obj: ClaimSubmission) -> str:
        return map_db_status_to_api(obj)

    def get_acknowledgedAt(self, obj: ClaimSubmission) -> str | None:
        """API Spec §5.7 p.60 `Submission.acknowledgedAt`: "When DHPO
        acknowledged" (WP-76). Added alongside the raw `acknowledged_at`
        DB field rather than replacing it — the same coexistence pattern
        already established for `status`/`apiStatus` in this serializer
        (module docstring). The other `Submission` schema fields that share
        this same snake_case-vs-camelCase gap (`claimId`, `dispositionFlag`,
        `submittedAt`, `gross`/`patientShare`/`net`) are a pre-existing,
        broader mismatch found during the WP-76 completion check but left
        unfixed here — see MOCK-DATA-LEDGER.md and WP-COMPLETION-LOG.md."""
        return obj.acknowledged_at.isoformat() if obj.acknowledged_at else None

    def get_transactionReference(self, obj: ClaimSubmission) -> str | None:
        """API Spec §5.7 p.60: "The stable reference the idempotent send is
        keyed on." Neither `claim_submission` nor `eclaim_payload` has a
        dedicated column for this (checked LLD §3.3.7 p.34 directly) — the
        `eclaim_payload` row itself already *is* "the rendered eClaimLink
        XML transaction for a submission" (LLD's own words), so its id
        fills this role without inventing a column the schema doesn't
        have."""
        payload = _latest_eclaim_payload(obj)
        return str(payload.id) if payload else None

    def get_signature(self, obj: ClaimSubmission) -> dict | None:
        """API Spec §5.7 p.60 `Submission.signature`: `{ signerLicenceId,
        signedAt, algorithm }`. Reconstructed from `eclaim_payload.
        sender_id`/`generated_at` + `signature_ref` — WP-74's `Signature`
        value itself is never persisted verbatim (only its `reference`,
        LLD §3.3.7 p.34 — the DB has no `algorithm` column), so `algorithm`
        is filled in from the mock signer's one known constant rather than
        recovered from the row. Safe only because exactly one (mock)
        algorithm exists in this environment today — a real KMS signer
        that could vary per-payload would need its own column for this,
        a genuine (not yet hit) schema gap, see MOCK-DATA-LEDGER.md."""
        payload = _latest_eclaim_payload(obj)
        if payload is None or not payload.signature_ref:
            return None
        return {
            "signerLicenceId": payload.sender_id,
            "signedAt": payload.generated_at.isoformat(),
            "algorithm": MOCK_SIGNING_ALGORITHM,
        }

    def get_rejection(self, obj: ClaimSubmission) -> dict | None:
        """API Spec §5.7 p.60 `Submission.rejection`: "Present when status
        is REJECTED." WP-77's `services.capture_rejection` writes its
        findings as `scrub_finding` rows (LLD §12.H p.119: "Data/Config:
        scrub_finding (rejection-sourced)") — the same table WP-72's
        pre-submission scrub uses, since the LLD defines no separate table
        for this. Reconstructed here from those rows, mirroring
        `serialize_scrub_result`'s own "read what was persisted" approach.

        `kind` is hardcoded to `FAILED_UPLOAD` — the only outcome the
        provided `Failed-Upload Rejection (...).json` fixture describes;
        `SCHEMA`/`BUSINESS_RULE`/`DUPLICATE` aren't distinguishable from
        what this mock produces (MOCK-DATA-LEDGER.md).         `rawReference` has
        no dedicated column (checked LLD §3.3.7 p.34-35 directly, same
        situation as `transactionReference`) so it is not reconstructable
        from persisted state — the raw DHPO reference lives only in the
        `CLAIM_REJECTED` audit event's detail string.

        Gated on `apiStatus == "REJECTED"` (not the raw DB `status`) since
        WP-78: `claim_submission.status` stays `Rejected` in the DB forever
        once any resubmission is lodged (`map_db_status_to_api`'s
        docstring), but this field must stop being shown once the
        resubmission is in flight (`RESUBMITTED`) or has cleanly resolved
        (`SUBMITTED_ACKNOWLEDGED`) — a corrected, acknowledged claim should
        not still report its superseded original rejection here. The full
        per-attempt history (including every rejection) is what
        `services.submission_attempts` (`GET .../submission/attempts`) is
        for.
        """
        if map_db_status_to_api(obj) != "REJECTED":
            return None
        findings = _rejection_sourced_findings(obj)
        return {
            "rejectedAt": obj.acknowledged_at.isoformat() if obj.acknowledged_at else None,
            "kind": "FAILED_UPLOAD",
            "findings": [_finding_dict(f) for f in findings],
            "rawReference": None,
        }


def _pre_submission_findings(submission: ClaimSubmission):
    """`scrub_finding` rows written by WP-72's `run_scrub` (before
    transmission), excluding any WP-77 rejection-sourced rows written
    afterwards by `services.capture_rejection`. The LLD schema has no
    column distinguishing the two (both are plain `scrub_finding` rows,
    LLD §12.H p.119's own "scrub_finding (rejection-sourced)" wording), so
    this uses the one real, always-present cutoff that already exists:
    `submitted_at` — scrub always runs before transmission, rejection
    capture always runs after. While still `Scrubbing` (`submitted_at` is
    None), every finding is necessarily scrub-sourced."""
    findings = submission.scrub_findings.all()
    if submission.submitted_at is not None:
        findings = findings.filter(created_at__lte=submission.submitted_at)
    return list(findings)


def _rejection_sourced_findings(submission: ClaimSubmission):
    """The complement of `_pre_submission_findings` — see its docstring."""
    if submission.submitted_at is None:
        return []
    return list(submission.scrub_findings.filter(created_at__gt=submission.submitted_at))


def _finding_dict(finding) -> dict:
    return {
        "ruleId": finding.brvr_rule_id,
        "severity": map_db_severity_to_api(finding.severity),
        "field": f"{finding.object}.{finding.element}" if finding.element else finding.object,
        "message": finding.message,
        "requiredFix": finding.fix,
        # Not reconstructable from a persisted `scrub_finding` row — the LLD
        # schema (§3.3.7 p.34) has no `value` column, only object/element/
        # message/severity/fix. Only a *live* `scrub.run_scrub()` result can
        # ever carry `value`; see scrub.py module docstring.
        "value": None,
    }


def serialize_scrub_result(submission: ClaimSubmission) -> dict:
    """Reconstruct the API Spec §5.7 `ScrubResult` shape from the
    persisted `scrub_finding` rows for `GET .../submission/scrub` — this
    reads what the last `run_scrub` call wrote, it does not re-run checks.

    `scrubbedAt` uses `claim_submission.updated_at` as a stand-in for a
    dedicated "last scrubbed at" column, which the LLD schema does not
    define for `claim_submission` (only `submitted_at`/`acknowledged_at`
    exist) — see MOCK-DATA-LEDGER.md.

    Only pre-submission (WP-72) findings are included — see
    `_pre_submission_findings`'s docstring for why WP-77's
    rejection-sourced rows must be excluded here.
    """
    findings = _pre_submission_findings(submission)
    blockers = [f for f in findings if f.severity == ScrubSeverity.BLOCKER]
    warnings = [f for f in findings if f.severity == ScrubSeverity.WARNING]
    return {
        "passed": not blockers,
        "blockers": [_finding_dict(f) for f in blockers],
        "warnings": [_finding_dict(f) for f in warnings],
        "registerVersion": MOCK_REGISTER_VERSION,
        "scrubbedAt": submission.updated_at.isoformat(),
    }

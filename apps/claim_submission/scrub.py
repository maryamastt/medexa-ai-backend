"""
WP-72 — BRVR pre-submission scrub.

Runs a small, hand-authored set of eClaimLink BRVR checks (LLD §3.9.4 p.75,
§3.3.10 p.42-43; API Specification §5.7 pp.60-61) against an assembled
`claim_submission` before it may be XML-rendered/signed (WP-73/74). Only the
rule ids this module has a Python check function for are ever evaluated —
see apps/claim_submission/MOCK-DATA-LEDGER.md item #2 for exactly which
three (`ECL-VR-017`, `ECL-VR-014`, `ECL-VR-043`) are implemented today,
copied verbatim from the real `Mock BRVR Error Fixtures (WP-72).json` fixture
(Downloads), and why the full `ECL-VR-001...194` register isn't. Every check
function is keyed by the `BrvrRule.ecl_vr_id` it implements, and only runs
if that row exists and is active in the DB
(`apps/rules/migrations/0003_seed_mock_brvr_rules.py` seeds the three mock
ones with `local=True`) — adding a real, imported rule later only requires
adding its check function here, never touching the caller.

`ScrubFinding.message` = `BrvrRule.rule` **read live from the DB** at scrub
time, per LLD §3.3.10 p.42 ("the validation rule text, verbatim") and API
Spec §5.7 p.61 ("the register's rule text, quoted verbatim") — it is never
duplicated as a separate hardcoded string here. `requiredFix` has no DB
column (checked against the LLD `brvr_rule`/`scrub_finding` schemas — neither
has one), so it is a per-check-function constant, matching the exact wording
of the real fixture file.

`value` (API Spec §5.7 p.61: "the offending value, where safe to echo —
never an identifier") has no `scrub_finding` DB column either (LLD §3.3.7
p.34 lists only `object`/`element`/`message`/`severity`/`fix`), so it only
ever appears in a *live* `run_scrub()` result, never in `GET .../submission/
scrub`'s reconstruction from persisted rows (`serializers.
serialize_scrub_result` — see its docstring).

`scrub_finding` lifecycle on re-scrub is not specified by the four documents
(see ledger "Gaps" section). This module's choice: **replace** — each call
to `run_scrub` deletes this submission's prior findings and writes the
current set, so `scrub_flags` and `apiStatus` always reflect the latest
state of the claim, not stale historical findings.

**WP-78 addendum**: "replace" must never delete WP-77's rejection-sourced
`scrub_finding` rows (the ones `services.capture_rejection` writes *after*
`submitted_at` — see `serializers._rejection_sourced_findings`) — those are
the correction-loop record a resubmission is supposed to be *fixing*, not
supplanting. `resubmit_claim_submission` re-runs this same scrub gate on the
corrected claim before retransmitting (SOW WP-78: "reassemble, re-scrub,
re-sign"), so the delete is scoped to pre-submission-only findings
(`created_at <= submitted_at`) once a submission has ever been submitted —
this is the one, previously-flagged edge case from the WP-77 completion
check (MOCK-DATA-LEDGER.md), now resolved here rather than left open.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

from django.utils import timezone

from apps.audit.services import log_event
from apps.claim_submission.models import ClaimSubmission, ScrubFinding
from apps.claims.models import Case
from apps.common.enums import AuditAction, DiagnosisType, ScrubSeverity
from apps.rules.models import BrvrRule

# Ledger item #3 — no real BRVR register import has happened yet, so there is
# no real `registerVersion` to report. Swap point: once the real eClaimLink
# spreadsheet is imported, replace this with the actual register version tag
# that ships with it.
MOCK_REGISTER_VERSION = "MOCK-DEV-0"

_DHA_LICENSE_RE = re.compile(r"^DHA-P-\d{7}$")

# DB `scrub_severity` enum is `Blocker|Warning` (LLD §3.3.7 p.34, matches
# ScrubSeverity in apps/common/enums.py). The API Spec §5.7 p.61 wire format
# is uppercase `BLOCKER|WARNING`. Same pattern as
# serializers.map_db_status_to_api — DB enum is never renamed, this is a
# one-way, serialization-time view.
_SEVERITY_TO_API = {
    ScrubSeverity.BLOCKER: "BLOCKER",
    ScrubSeverity.WARNING: "WARNING",
}


def map_db_severity_to_api(db_severity: str) -> str:
    return _SEVERITY_TO_API.get(db_severity, db_severity)


@dataclass
class Finding:
    ecl_vr_id: str
    object: str
    element: str | None
    message: str
    severity: str
    fix: str | None = None
    value: str | None = None


def _check_ecl_vr_017(case: Case, submission: ClaimSubmission, rule_text: str) -> list[Finding]:
    """Exactly one Principal diagnosis."""
    principal_count = case.diagnoses.filter(type=DiagnosisType.PRINCIPAL).count()
    if principal_count == 1:
        return []
    return [
        Finding(
            ecl_vr_id="ECL-VR-017",
            object="Diagnosis",
            element="Type",
            message=rule_text,
            severity=ScrubSeverity.BLOCKER,
            fix="Ensure one diagnosis in the array has Type = 'Principal'.",
            value=str(principal_count),
        )
    ]


def _check_ecl_vr_014(case: Case, submission: ClaimSubmission, rule_text: str) -> list[Finding]:
    """Gross >= PatientShare + Net."""
    required_minimum = submission.patient_share_aed + submission.net_aed
    if submission.gross_aed >= required_minimum:
        return []
    return [
        Finding(
            ecl_vr_id="ECL-VR-014",
            object="Claim",
            element="Gross",
            message=rule_text,
            severity=ScrubSeverity.BLOCKER,
            fix="Recalculate Activity amounts so Gross >= PatientShare + Net.",
            value=str(submission.gross_aed),
        )
    ]


def _check_ecl_vr_043(case: Case, submission: ClaimSubmission, rule_text: str) -> list[Finding]:
    """Every billed line's clinician id looks like a DHA practitioner license."""
    findings: list[Finding] = []
    for line in case.service_lines.all():
        clinician_id = (line.clinician_id or "").strip()
        if _DHA_LICENSE_RE.match(clinician_id):
            continue
        findings.append(
            Finding(
                ecl_vr_id="ECL-VR-043",
                object="Activity",
                element="Clinician",
                message=rule_text,
                severity=ScrubSeverity.BLOCKER,
                fix="Ensure Clinician ID matches format DHA-P-#######.",
                # Not echoed as `value` — a clinician licence id identifies a
                # specific person, and API Spec §5.7 p.61 says `value` is
                # "never an identifier".
                value=None,
            )
        )
    return findings


SCRUB_CHECKS: dict[str, Callable[[Case, ClaimSubmission, str], list[Finding]]] = {
    "ECL-VR-017": _check_ecl_vr_017,
    "ECL-VR-014": _check_ecl_vr_014,
    "ECL-VR-043": _check_ecl_vr_043,
}


def _active_rule_text() -> dict[str, str]:
    """`{ecl_vr_id: rule text}` for every implemented check that also has a
    live, non-deleted `BrvrRule` row — see module docstring on why `message`
    is read from here rather than hardcoded per check function."""
    return dict(
        BrvrRule.objects.filter(ecl_vr_id__in=SCRUB_CHECKS.keys()).values_list("ecl_vr_id", "rule")
    )


def run_scrub(submission: ClaimSubmission, *, actor=None) -> dict:
    """Run every implemented+registered BRVR check, persist the findings
    (replacing whatever was there before — see module docstring), and return
    the API Spec §5.7 `ScrubResult` shape."""
    case = (
        Case.objects.select_related("tenant")
        .prefetch_related("diagnoses", "service_lines")
        .get(pk=submission.case_id)
    )

    findings: list[Finding] = []
    for ecl_vr_id, rule_text in _active_rule_text().items():
        check = SCRUB_CHECKS[ecl_vr_id]
        findings.extend(check(case, submission, rule_text))

    stale_findings = ScrubFinding.objects.filter(claim_submission=submission)
    if submission.submitted_at is not None:
        # Already submitted at least once (this is a re-scrub during WP-78
        # resubmission) — only pre-submission findings are "stale"; anything
        # written after `submitted_at` is WP-77's rejection-sourced record
        # and must survive this replace (module docstring "WP-78 addendum").
        stale_findings = stale_findings.filter(created_at__lte=submission.submitted_at)
    stale_findings.delete()
    ScrubFinding.objects.bulk_create(
        [
            ScrubFinding(
                tenant_id=submission.tenant_id,
                claim_submission=submission,
                brvr_rule_id=finding.ecl_vr_id,
                object=finding.object,
                element=finding.element,
                message=finding.message,
                severity=finding.severity,
                fix=finding.fix,
            )
            for finding in findings
        ]
    )

    submission.scrub_flags = len(findings)
    submission.save(update_fields=["scrub_flags"])

    blockers = [f for f in findings if f.severity == ScrubSeverity.BLOCKER]
    warnings = [f for f in findings if f.severity == ScrubSeverity.WARNING]
    passed = not blockers

    actor_label = getattr(actor, "email", None) or (str(getattr(actor, "pk", actor)) if actor else "system")
    try:
        log_event(
            action=AuditAction.CLAIM_SCRUB_PASSED if passed else AuditAction.CLAIM_SCRUB_BLOCKED,
            detail=(
                f"claim_submission {submission.id} scrub: {len(blockers)} blocker(s), "
                f"{len(warnings)} warning(s)"
            ),
            tenant=case.tenant,
            case=case,
            actor=actor_label,
        )
    except Exception:  # noqa: BLE001 - audit logging must never break the pipeline
        pass

    def _as_dict(f: Finding) -> dict:
        return {
            "ruleId": f.ecl_vr_id,
            "severity": map_db_severity_to_api(f.severity),
            "field": f"{f.object}.{f.element}" if f.element else f.object,
            "message": f.message,
            "requiredFix": f.fix,
            "value": f.value,
        }

    return {
        "passed": passed,
        "blockers": [_as_dict(f) for f in blockers],
        "warnings": [_as_dict(f) for f in warnings],
        "registerVersion": MOCK_REGISTER_VERSION,
        "scrubbedAt": timezone.now().isoformat(),
    }

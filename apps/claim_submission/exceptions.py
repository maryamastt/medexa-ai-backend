"""Exceptions for Group H (WP-71...78) claim submission services."""
from __future__ import annotations

# Priority order when a raise site bundles more than one blocker category —
# API Spec §3.13/§5.7 error codes, most specific/non-overridable first.
# Every blocker string raised by services.py is prefixed "<CODE>: ..." at the
# point it's collected; this is how the view layer recovers a single
# top-level `error.code` (§3.11) for a batch of otherwise free-text reasons
# without carrying a second parallel structure through the exception.
_CODE_PRIORITY = ("QUERY_OPEN", "INVALID_STATE_TRANSITION", "VALIDATION_FAILED", "DOMAIN_RULE_VIOLATION")


class ClaimAssemblyBlocked(Exception):
    """WP-71: the case cannot be assembled into a `claim_submission` work item yet.

    Raised for both "not reviewer-approved" and the API Spec §5.7 p.60
    upstream gates (unresolved documentation query, missing authorization
    reference on an auth-required service line) as well as a WP-41 canonical
    Claim validation failure — callers get one exception type with a
    structured list of reasons, not three different shapes to handle.
    """

    def __init__(self, blockers: list[str]):
        self.blockers = list(blockers)
        super().__init__("Claim assembly blocked: " + "; ".join(self.blockers))

    @property
    def error_code(self) -> str:
        for code in _CODE_PRIORITY:
            if any(b.startswith(f"{code}:") for b in self.blockers):
                return code
        return "DOMAIN_RULE_VIOLATION"  # pragma: no cover - defensive default


class ClaimScrubBlocked(Exception):
    """WP-75: `POST /submission` halted because the server-side BRVR scrub
    (always re-run at submission time, per API Spec §5.7 p.62: "The scrub
    runs server-side regardless of whether the client called it first")
    found at least one `Blocker`-severity finding.

    Carries the full `ScrubResult` dict (`scrub.run_scrub`'s return value)
    rather than a flat blocker-string list like `ClaimAssemblyBlocked`,
    since the API Spec's `422 SCRUB_BLOCKED` example (§5.7 p.62) projects
    each finding's `ruleId`/`requiredFix` into `error.details[]`, not just
    free text.
    """

    error_code = "SCRUB_BLOCKED"

    def __init__(self, scrub_result: dict):
        self.scrub_result = scrub_result
        blocker_count = len(scrub_result["blockers"])
        super().__init__(f"Submission halted: {blocker_count} BRVR blocker(s) must be resolved.")

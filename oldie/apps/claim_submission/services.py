"""
WP-71 — Claim assembly: reviewer-approved `case` -> validated Group D
canonical Claim -> `claim_submission` work item.

Trigger (LLD §6.4 p.87; LLD §12.H p.118): "reviewer approves the case."
Pipeline (LLD §12.H p.118):

    Approved case -> load source data -> Group D Claim mapper
        -> Claim(use=claim) -> WP-41 validation -> claim_submission work item

WP-72 (scrub.py), WP-73 (xml_builder.py), WP-74 (signing.py), WP-75/76/77
(transport.py) are orchestrated from here but implemented in their own
modules; this module intentionally does NOT reimplement transport itself —
that belongs to Group E (apps.integrations) once that adapter exists.
WP-78 (resubmission) is implemented here too (`resubmit_claim_submission`),
reusing the same assemble->scrub->sign->transmit pipeline per SOW p.45:
"the corrected EclaimData is re-run through WP-71 to WP-75."
"""
from __future__ import annotations

import uuid
from decimal import Decimal
from typing import TYPE_CHECKING

from django.db import transaction
from django.utils import timezone

from apps.audit.services import log_event
from apps.claim_submission.exceptions import ClaimAssemblyBlocked, ClaimScrubBlocked
from apps.claim_submission.models import ClaimSubmission, EclaimPayload, Resubmission, ScrubFinding
from apps.claims.models import Case
from apps.common.enums import (
    AuditAction,
    CaseStatus,
    ClaimSubmissionStatus,
    EclaimTransactionType,
    PreAuthDecision,
    QueryStatus,
    ResubmissionStatus,
    ResubmissionType,
    ScrubSeverity,
)
from apps.group_d.mappers.claim_mapper import to_fhir as case_to_fhir_claim
from apps.group_d.validation.errors import GroupDValidationError
from apps.group_d.validation.validator import validate_or_raise
from apps.encounters.gates import EligibilityGateError, assert_case_eligibility_verified

if TYPE_CHECKING:
    from apps.claim_submission.signing import Signature


def _actor_label(actor) -> str:
    if actor is None:
        return "system"
    return getattr(actor, "email", None) or str(getattr(actor, "pk", actor))


def _audit(action: str, case: Case, *, actor=None, detail: str = "") -> None:
    try:
        log_event(action=action, detail=detail, tenant=case.tenant, case=case, actor=_actor_label(actor))
    except Exception:  # noqa: BLE001 - audit logging must never break the pipeline
        pass


def assert_claim_submission_eligibility(case: Case, *, actor=None) -> None:
    """Fail closed before any Claim Submission artefact can be created.

    The Visit is the canonical eligibility owner.  Legacy Case/Claim callers
    therefore use the Case's required Visit instead of maintaining a second
    claim-scoped eligibility decision.
    """
    try:
        assert_case_eligibility_verified(case)
    except EligibilityGateError as exc:
        state = exc.detail["error"]["currentState"]
        _audit(
            AuditAction.CLAIM_SCRUB_BLOCKED,
            case,
            actor=actor,
            detail=f"ELIGIBILITY_NOT_VERIFIED: Visit eligibility state is {state}.",
        )
        raise


def open_documentation_query_blockers(case: Case) -> list[str]:
    """The `QUERY_OPEN` gate alone (API Spec §5.7 p.60), reusable outside
    assembly — the spec requires it enforced on **both**
    `POST /submission/scrub` and `POST /submission`, and a query can open
    after a case's claim_submission already exists, so this can't only be
    checked once at assembly time."""
    return [
        f"QUERY_OPEN: unresolved documentation query {query.id} ({query.reason}) is still open."
        for query in case.documentation_queries.filter(status=QueryStatus.OPEN)
    ]


def _collect_upstream_blockers(case: Case) -> list[str]:
    """API Spec §5.7 p.60 upstream gates, checked before a `claim_submission`
    row is ever created. These are two genuinely distinct gates, not one:

      - **Open documentation query** (`QUERY_OPEN`, API Spec §5.7 p.60) — an
        unresolved `DocumentationQuery` (apps.encounters.models) against the
        case's note. "Not overridable by cases:override." Distinct from...
      - **Per-line documentation readiness** — `service_line.doc_ready`
        (LLD §3.3.3), whether supporting docs are attached to a specific
        billed line.
      - an authorization-required service line must carry its authorization
        reference;
      - a claim needs at least one service line and one diagnosis (WP-41's
        claim-2/claim-3 invariants would catch this too, but failing fast
        here with a clearer message avoids a confusing FHIR-shaped error for
        what is really "nothing to bill yet").
    """
    blockers: list[str] = list(open_documentation_query_blockers(case))

    service_lines = list(case.service_lines.all())

    if not service_lines:
        blockers.append("DOMAIN_RULE_VIOLATION: Case has no service lines to bill.")
    if not case.diagnoses.exists():
        blockers.append("DOMAIN_RULE_VIOLATION: Case has no diagnoses.")

    for line in service_lines:
        if not line.doc_ready:
            blockers.append(
                f"DOMAIN_RULE_VIOLATION: Service line {line.activity_id} ({line.code_id}) has an "
                "unresolved documentation query (doc_ready=False)."
            )
        if line.auth_required and not line.prior_authorization_id:
            blockers.append(
                f"DOMAIN_RULE_VIOLATION: Service line {line.activity_id} ({line.code_id}) requires "
                "prior authorization but carries no authorization reference."
            )

    return blockers


def build_canonical_claim(case: Case) -> dict:
    """Group D Claim mapper + WP-41 validation only — no persistence.

    Raises `ClaimAssemblyBlocked` (wrapping the WP-41 field errors) instead
    of `GroupDValidationError` so callers only ever handle one exception
    shape for "this case can't be assembled right now".
    """
    claim_dict = case_to_fhir_claim(case)
    try:
        validate_or_raise(claim_dict, "Claim")
    except GroupDValidationError as exc:
        raise ClaimAssemblyBlocked(
            [f"VALIDATION_FAILED: {e.path}: {e.message}" for e in exc.result.errors]
        ) from exc
    return claim_dict


def preview_claim_submission(case: Case) -> dict:
    """Read-only WP-71 preview of the internal canonical Claim dict — kept
    for debugging the Group D mapping, but no longer what
    `GET /submission/preview` returns to clients (see
    `preview_claim_submission_xml` — API Spec §5.7 p.62 wants the rendered
    XML, not this).

    Builds and WP-41-validates the canonical Claim without creating or
    mutating a `claim_submission` row. Per WP-74's note, this preview is
    always unsigned; signing only happens as part of actual submission.
    """
    return build_canonical_claim(case)


def _submission_fields(case: Case) -> dict:
    """Shared by `assemble_claim_submission` (persists) and
    `preview_claim_submission_xml` (doesn't) so the two can never derive
    Gross/Net/payer/tpa differently."""
    net = sum((line.net_aed for line in case.service_lines.all()), Decimal("0"))
    return dict(
        tenant_id=case.tenant_id,
        case=case,
        claim_id=case.case_ref,
        payer=case.payer,
        tpa=case.coverage.tpa if case.coverage_id else None,
        gross_aed=net,
        net_aed=net,
        status=ClaimSubmissionStatus.SCRUBBING,
    )


def preview_claim_submission_xml(case: Case) -> tuple[str, ClaimSubmission]:
    """WP-73 — backs `GET /v1/cases/{caseId}/submission/preview` for real
    (API Spec §5.7 p.62): "Returns the Claim.Submission XML exactly as it
    would be transmitted ... Unsigned. The signature is applied at
    submission (WP-74); a preview is not a transmittable artefact."

    Runs the same upstream + WP-41 gates as `assemble_claim_submission`
    (a preview of a case that couldn't actually be assembled would be
    misleading), then renders XML off the case's existing `claim_submission`
    row if WP-71 has already run, or an equivalent *unsaved* one otherwise —
    a preview must work before assembly too, not only after it, and must
    never itself create a row (unlike the real `POST /submission`).

    Returns `(xml_text, submission)` — the caller needs `submission` for
    `dispositionFlag` in the JSON-negotiated response shape.
    """
    from apps.claim_submission.xml_builder import render_claim_submission_xml

    case = Case.objects.select_related("tenant", "payer", "coverage", "coverage__tpa", "encounter").get(pk=case.pk)

    blockers = _collect_upstream_blockers(case)
    if blockers:
        raise ClaimAssemblyBlocked(blockers)
    build_canonical_claim(case)

    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if submission is None:
        submission = ClaimSubmission(**_submission_fields(case))

    xml_text = render_claim_submission_xml(case, submission)
    return xml_text, submission


def sign_claim_submission(case: Case) -> tuple[str, "Signature", ClaimSubmission]:
    """WP-74 — render (WP-73) then PKI-sign (mock — see `signing.py` module
    docstring) the `Claim.Submission` XML for a case.

    Runs the same gates as `preview_claim_submission_xml` (a claim that
    can't be assembled/previewed can't be signed either), then hands the
    rendered XML to the mock signer. Returns `(xml_text, signature,
    submission)` — nothing is persisted here; writing `signature.reference`
    onto an `eclaim_payload` row is WP-75's job (LLD §8.4 p.93: "Persist"
    happens at submit time, not at generation/signing time).
    """
    from apps.claim_submission.signing import sign_claim_submission_xml

    xml_text, submission = preview_claim_submission_xml(case)
    signature = sign_claim_submission_xml(xml_text, facility_license=case.tenant.facility_license)
    return xml_text, signature, submission


@transaction.atomic
def assemble_claim_submission(case: Case, *, actor=None) -> ClaimSubmission:
    """WP-71: assemble the canonical Claim and create/return its
    `claim_submission` work item (status=Scrubbing — WP-72 runs next).

    Idempotent against a submission still in Scrubbing (re-triggering
    assembly, e.g. after a minor correction, does not create a duplicate
    in-flight row); a submission that has already moved to Submitted/
    Acknowledged/Rejected is left alone here — resubmission is WP-78.
    """
    case = Case.objects.select_related("tenant", "payer", "coverage", "coverage__tpa", "visit").get(pk=case.pk)

    assert_claim_submission_eligibility(case, actor=actor)

    if case.status != CaseStatus.APPROVED:
        blockers = [f"INVALID_STATE_TRANSITION: Case is not reviewer-approved yet (status={case.status})."]
        _audit(AuditAction.CLAIM_SCRUB_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    blockers = _collect_upstream_blockers(case)
    if blockers:
        _audit(AuditAction.CLAIM_SCRUB_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    # WP-41 gate — a structurally/referentially invalid canonical Claim must
    # never reach a claim_submission row.
    build_canonical_claim(case)

    existing = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case, status=ClaimSubmissionStatus.SCRUBBING)
        .order_by("-created_at")
        .first()
    )
    if existing is not None:
        return existing

    # Gross/Net per the DHPO Claim.Submission shape (LLD Chapter 4 pp.77-80):
    # documents do not specify a patient-share computation formula, so it
    # defaults to 0 (model default) until Group K/pricing defines one.
    submission = ClaimSubmission.objects.create(**_submission_fields(case))
    _audit(
        AuditAction.CLAIM_ASSEMBLED,
        case,
        actor=actor,
        detail=f"claim_submission {submission.id} assembled for {case.case_ref}",
    )
    return submission


def _mock_xml_s3_key(case: Case, submission: ClaimSubmission) -> str:
    """No S3 (or any object-storage) integration exists anywhere in this
    codebase yet (checked `config/settings.py` — no bucket, no
    django-storages/boto3) — this mints a plausible, uniquely-identifying
    key in the shape a real one would take, without writing any bytes
    anywhere. LLD §3.3.7 p.35: "The XML body ... is never stored in the
    row; only the S3 key is kept" — that principle already holds; only the
    *object store itself* is the mock here, tracked in
    MOCK-DATA-LEDGER.md."""
    return f"eclaim/{case.tenant_id}/{submission.id}/claim-submission-{uuid.uuid4()}.xml"


@transaction.atomic
def submit_claim_submission(case: Case, *, actor=None) -> ClaimSubmission:
    """WP-75 — the real API Spec §5.7 p.62 `POST /submission`: "Scrubs,
    generates the XML, signs it with the facility's KMS key and transmits
    to DHPO via EDCH (WP-73 … WP-75)."

    Pipeline (LLD §8.4 p.93 "Outbound submission flow"):

        assemble (WP-71, idempotent) -> scrub (WP-72) -> render + sign
            (WP-73/74) -> envelope + persist `eclaim_payload` (WP-75)
            -> transmit (mock EDCH/DHPO, WP-75) -> advance
            `claim_submission.status` -> Submitted

    Raises:
      - `ClaimAssemblyBlocked` (`INVALID_STATE_TRANSITION`) if the case
        isn't approved, an upstream gate fails, or (new here) a submission
        for this case has already left `Scrubbing` — "not approved, or
        already submitted" is one documented error condition (API Spec
        §5.7 p.62), so it is one exception here too.
      - `ClaimScrubBlocked` (`SCRUB_BLOCKED`) if the mandatory re-scrub
        (spec: "runs server-side regardless of whether the client called
        it first") finds a Blocker finding.
      - `transport.TransportUnavailable` if the (mocked) EDCH channel
        cannot be reached — maps to `503 DEPENDENCY_UNAVAILABLE`.
    """
    from apps.claim_submission.scrub import run_scrub
    from apps.claim_submission.signing import sign_claim_submission_xml
    from apps.claim_submission.transport import upload_transaction
    from apps.claim_submission.xml_builder import receiver_id_for_case, render_claim_submission_xml

    case = Case.objects.select_related(
        "tenant", "payer", "coverage", "coverage__tpa", "encounter", "visit"
    ).get(pk=case.pk)

    existing = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if existing is not None and existing.status != ClaimSubmissionStatus.SCRUBBING:
        blockers = [
            f"INVALID_STATE_TRANSITION: Claim {existing.claim_id} has already been submitted "
            f"(status={existing.status})."
        ]
        _audit(AuditAction.CLAIM_SCRUB_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    # WP-71 — idempotent while Scrubbing; raises ClaimAssemblyBlocked itself
    # for "not approved" / upstream gates / WP-41 validation failures.
    submission = assemble_claim_submission(case, actor=actor)

    # WP-72 — mandatory, server-side, unconditionally re-run (spec: the
    # client having already called `POST /submission/scrub` changes
    # nothing here).
    scrub_result = run_scrub(submission, actor=actor)
    if not scrub_result["passed"]:
        raise ClaimScrubBlocked(scrub_result)

    # WP-73 / WP-74 — render then sign.
    xml_text = render_claim_submission_xml(case, submission)
    signature = sign_claim_submission_xml(xml_text, facility_license=case.tenant.facility_license)
    # SOW WP-74 acceptance criteria (p.44 §3.10): "each signing event
    # produces an AuditEvent." `sign_claim_submission` (the standalone,
    # non-persisting preview/dry-run signer used by tests and any future
    # preview endpoint) deliberately does NOT audit — it can be called
    # repeatedly with no side effects, same as `preview_claim_submission_xml`.
    # This is the one signing call that actually feeds a transmitted
    # payload, so it's the one that counts as "a signing event" here.
    _audit(
        AuditAction.CLAIM_SIGNED,
        case,
        actor=actor,
        detail=f"claim_submission {submission.id} signed (ref={signature.reference}).",
    )

    # WP-75 — envelope + transmit (mock EDCH/DHPO — see transport.py).
    # `upload_result.transaction_reference` has no dedicated LLD column to
    # live in (neither `claim_submission` nor `eclaim_payload` has one —
    # checked §3.3.7 directly); `eclaim_payload.id` fills the same "stable
    # reference the idempotent send is keyed on" role for the API
    # (serializers.py), so the raw DHPO-minted value is only kept in the
    # audit trail here, not lost.
    upload_result = upload_transaction(xml_text)

    payload = EclaimPayload.objects.create(
        tenant_id=case.tenant_id,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
        sender_id=case.tenant.facility_license,
        receiver_id=receiver_id_for_case(case, submission),
        payer_id=submission.payer.payer_code,
        xml_s3_key=_mock_xml_s3_key(case, submission),
        signature_ref=signature.reference,
    )

    submission.status = ClaimSubmissionStatus.SUBMITTED
    submission.submitted_at = timezone.now()
    submission.save(update_fields=["status", "submitted_at", "updated_at"])

    _audit(
        AuditAction.CLAIM_SUBMITTED,
        case,
        actor=actor,
        detail=(
            f"claim_submission {submission.id} transmitted as eclaim_payload {payload.id} "
            f"(DHPO transaction reference {upload_result.transaction_reference})"
        ),
    )
    from apps.claim_submission.case_sync import sync_case_on_submit

    sync_case_on_submit(case, actor=actor, claim_submission_id=submission.id)
    return submission


def _latest_resubmission(submission: ClaimSubmission) -> Resubmission | None:
    """The most recent `resubmission` row lodged against this
    `claim_submission` (WP-78), if any — LLD §3.3.7 p.36: "A Rejected
    resubmission can be corrected and re-lodged again," so more than one can
    exist over time; only the latest one is ever "in flight" or awaiting a
    verdict."""
    return submission.resubmissions.order_by("-submitted_at").first()


@transaction.atomic
def capture_acknowledgement(case: Case, *, actor=None) -> ClaimSubmission:
    """WP-76 — LLD §12.H p.118 "capture the upload response and any
    subsequent acknowledgement; on accept, advance to
    SUBMITTED_ACKNOWLEDGED". API Spec §5.7 has no dedicated endpoint for
    this (checked directly — the only Group H operations are scrub/preview/
    submission/resubmit/attempts); `GET .../submission` is how a client
    observes it, via `acknowledged_at`/`apiStatus`. This is therefore the
    backend "capture" step a real EventBridge-scheduled poll or webhook
    handler (LLD §8.5) would call, not something this codebase exposes over
    HTTP.

    Idempotent like every other step in this pipeline (LLD §8.1 p.92): a
    submission already `Acknowledged` is returned unchanged rather than
    re-audited a second time for the same event.

    Raises `ClaimAssemblyBlocked` (`INVALID_STATE_TRANSITION`) if no
    submission exists yet, or the latest one is not in `Submitted` state —
    SOW §3.10 WP-76 p.44's precondition: "A claim is in Submitted state
    (WP-75) with a captured transport handle."

    **WP-78 addendum**: once `claim_submission.status` has moved to
    `Rejected` and a `resubmission` row exists (i.e. `apiStatus` reads
    `RESUBMITTED`, see `serializers.map_db_status_to_api`), the "current
    pending attempt" is the latest `Resubmission` row, not the original
    `claim_submission` — `claim_submission.status` intentionally stays
    frozen at `Rejected` (it is the *original* attempt's own outcome) once
    any resubmission is lodged, exactly as `map_db_status_to_api` already
    assumed before WP-78 existed. This function transparently operates on
    whichever one is actually `Submitted`/pending.
    """
    from apps.claim_submission.transport import poll_acknowledgement

    case = Case.objects.select_related("tenant").get(pk=case.pk)

    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if submission is None:
        blockers = ["INVALID_STATE_TRANSITION: Claim is not awaiting acknowledgement (status=no submission)."]
        _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    pending_resubmission = None
    if submission.status == ClaimSubmissionStatus.REJECTED:
        pending_resubmission = _latest_resubmission(submission)

    if pending_resubmission is not None:
        if pending_resubmission.status == ResubmissionStatus.ACKNOWLEDGED:
            return submission
        if pending_resubmission.status != ResubmissionStatus.SUBMITTED:
            blockers = [
                f"INVALID_STATE_TRANSITION: Claim is not awaiting acknowledgement "
                f"(resubmission status={pending_resubmission.status})."
            ]
            _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
            raise ClaimAssemblyBlocked(blockers)
    else:
        if submission.status == ClaimSubmissionStatus.ACKNOWLEDGED:
            return submission
        if submission.status != ClaimSubmissionStatus.SUBMITTED:
            blockers = [f"INVALID_STATE_TRANSITION: Claim is not awaiting acknowledgement (status={submission.status})."]
            _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
            raise ClaimAssemblyBlocked(blockers)

    payload = submission.eclaim_payloads.order_by("-generated_at").first()
    if payload is None:  # pragma: no cover - defensive; Submitted always has one (WP-75)
        blockers = ["INVALID_STATE_TRANSITION: Submitted claim has no transmitted eclaim_payload to correlate."]
        raise ClaimAssemblyBlocked(blockers)

    # WP-76 — mock inbound capture (transport.py); the "transport handle"
    # SOW §3.10 p.44 says this correlates on is `eclaim_payload.id` (see
    # transport.poll_acknowledgement's own docstring for why). For a pending
    # resubmission, `payload` above is that resubmission's own eclaim_payload
    # row (the newest one, WP-78's `resubmit_claim_submission` always creates
    # a fresh one), so the same correlation mechanism just works.
    ack = poll_acknowledgement(str(payload.id))

    if pending_resubmission is not None:
        pending_resubmission.status = ResubmissionStatus.ACKNOWLEDGED
        pending_resubmission.resolved_at = ack.timestamp
        pending_resubmission.save(update_fields=["status", "resolved_at", "updated_at"])
    else:
        submission.status = ClaimSubmissionStatus.ACKNOWLEDGED
        submission.acknowledged_at = ack.timestamp
        submission.save(update_fields=["status", "acknowledged_at", "updated_at"])

    _audit(
        AuditAction.CLAIM_ACKNOWLEDGED,
        case,
        actor=actor,
        detail=(
            f"claim_submission {submission.id} acknowledged "
            f"(DHPO acknowledgement transaction reference {ack.transaction_reference})"
            + (f" [resubmission {pending_resubmission.id}]" if pending_resubmission is not None else "")
        ),
    )
    from apps.claim_submission.case_sync import sync_case_on_acknowledge

    sync_case_on_acknowledge(case, actor=actor, claim_submission_id=submission.id)
    return submission


@transaction.atomic
def capture_rejection(case: Case, *, actor=None) -> ClaimSubmission:
    """WP-77 — SOW §3.10 WP-77 p.45: "Ingest a DHPO/EDCH rejection or
    Failed-Upload report, parse its reasons into an actionable correction
    list, mark the claim Rejected, and open the correction loop." Same
    "no HTTP endpoint, backend capture function only" reasoning as
    `capture_acknowledgement` (WP-76) — API Spec §5.7 defines none.

    Precondition (SOW p.45): "A submitted claim returns a rejection or
    Failed-Upload report rather than a positive acknowledgement" — same
    `Submitted`-only precondition as WP-76; a real caller would receive
    *one or the other* of `capture_acknowledgement`/`capture_rejection`
    for a given transport handle, never both.

    Postcondition (SOW p.45): status -> `Rejected`; each rejection reason
    becomes a `scrub_finding` row carrying its field, cited BRVR rule and
    fix ("rejection-sourced", LLD §12.H p.119) — the "correction task ...
    queued for correction and resubmission" the SOW describes *is* this
    Rejected status + its findings, surfaced through the existing
    `GET .../submission` (`rejection`) the same way WP-72's findings
    surface through `GET .../submission/scrub`; no separate task/worklist
    model exists anywhere in the LLD schema for this. No Bedrock/Claude
    call drafts the fix text (SOW's own "Bedrock/Claude drafts the
    plain-language correction guidance" from its Means & Area) — DHPO's
    own `suggestedFix` text is already plain language and is used
    verbatim, the same choice already made for WP-72's BRVR `fix` text
    (see scrub.py); documented in MOCK-DATA-LEDGER.md, not silently
    skipped.

    Idempotent, same as `capture_acknowledgement`: a submission already
    `Rejected` is returned unchanged rather than creating duplicate
    findings or audit events for a repeat delivery of the same rejection.

    **WP-78 addendum**: same "operate on the latest pending resubmission,
    not the frozen original" reasoning as `capture_acknowledgement` — see
    its docstring. A second (or later) rejection re-lodges the correction
    loop exactly like the first (LLD §3.3.7 p.36: "A Rejected resubmission
    can be corrected and re-lodged again").
    """
    from apps.claim_submission.transport import poll_rejection

    case = Case.objects.select_related("tenant").get(pk=case.pk)

    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if submission is None:
        blockers = ["INVALID_STATE_TRANSITION: Claim is not awaiting an acknowledgement/rejection (status=no submission)."]
        _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    pending_resubmission = None
    if submission.status == ClaimSubmissionStatus.REJECTED:
        pending_resubmission = _latest_resubmission(submission)

    if pending_resubmission is not None:
        if pending_resubmission.status == ResubmissionStatus.REJECTED:
            return submission
        if pending_resubmission.status != ResubmissionStatus.SUBMITTED:
            blockers = [
                f"INVALID_STATE_TRANSITION: Claim is not awaiting an acknowledgement/rejection "
                f"(resubmission status={pending_resubmission.status})."
            ]
            _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
            raise ClaimAssemblyBlocked(blockers)
    else:
        if submission.status == ClaimSubmissionStatus.REJECTED:
            return submission
        if submission.status != ClaimSubmissionStatus.SUBMITTED:
            blockers = [
                f"INVALID_STATE_TRANSITION: Claim is not awaiting an acknowledgement/rejection "
                f"(status={submission.status})."
            ]
            _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
            raise ClaimAssemblyBlocked(blockers)

    payload = submission.eclaim_payloads.order_by("-generated_at").first()
    if payload is None:  # pragma: no cover - defensive; Submitted always has one (WP-75)
        blockers = ["INVALID_STATE_TRANSITION: Submitted claim has no transmitted eclaim_payload to correlate."]
        raise ClaimAssemblyBlocked(blockers)

    rejection = poll_rejection(str(payload.id))

    ScrubFinding.objects.bulk_create(
        [
            ScrubFinding(
                tenant_id=case.tenant_id,
                claim_submission=submission,
                brvr_rule_id=error.rule_id,
                object=error.object,
                element=error.element,
                message=error.message,
                severity=ScrubSeverity.BLOCKER,
                fix=error.suggested_fix,
            )
            for error in rejection.errors
        ]
    )

    if pending_resubmission is not None:
        pending_resubmission.status = ResubmissionStatus.REJECTED
        pending_resubmission.resolved_at = rejection.timestamp
        pending_resubmission.save(update_fields=["status", "resolved_at", "updated_at"])
    else:
        submission.status = ClaimSubmissionStatus.REJECTED
        # LLD §3.3.7 p.34: `acknowledged_at` is documented as "When the
        # clearinghouse acknowledged / rejected" — one column, both outcomes;
        # no separate `rejected_at` column exists.
        submission.acknowledged_at = rejection.timestamp
        submission.save(update_fields=["status", "acknowledged_at", "updated_at"])

    _audit(
        AuditAction.CLAIM_REJECTED,
        case,
        actor=actor,
        detail=(
            f"claim_submission {submission.id} rejected "
            f"({len(rejection.errors)} finding(s); DHPO rejection transaction reference "
            f"{rejection.transaction_reference})"
            + (f" [resubmission {pending_resubmission.id}]" if pending_resubmission is not None else "")
        ),
    )
    from apps.claim_submission.case_sync import sync_case_on_reject
    from apps.claim_submission.rejection_escalation import maybe_escalate_repeated_rejection

    sync_case_on_reject(case, actor=actor, claim_submission_id=submission.id)
    maybe_escalate_repeated_rejection(case, actor=actor)
    return submission


def _mock_attachment_s3_key(case: Case, submission: ClaimSubmission) -> str:
    """Same mock-object-store approach as `_mock_xml_s3_key` — see its
    docstring. API Spec §5.7 p.63 `attachmentDocumentId` names a document
    from the Documents API (§5.3), but no Document model/app exists
    anywhere in this codebase yet (checked directly), so the client-supplied
    id is only ever used to derive a plausible, uniquely-identifying mock
    key — it is never resolved against a real document record or scanned
    for malware, both of which the real Documents API would do first."""
    return f"eclaim/{case.tenant_id}/{submission.id}/resubmission-attachment-{uuid.uuid4()}.pdf"


def _resubmittable_submission(case: Case) -> ClaimSubmission:
    """API Spec §5.7 p.63 `422 INVALID_STATE_TRANSITION` ("claim was never
    submitted, or is not in a resubmittable state"). "Resubmittable" means:
    the claim's own last outcome (either its first submission, or its own
    latest resubmission — LLD §3.3.7 p.36: "A Rejected resubmission can be
    corrected and re-lodged again") is `Rejected`, and no resubmission is
    currently in flight."""
    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if submission is None or submission.status != ClaimSubmissionStatus.REJECTED:
        current = submission.status if submission is not None else "no submission"
        raise ClaimAssemblyBlocked(
            [f"INVALID_STATE_TRANSITION: Claim is not in a resubmittable state (status={current})."]
        )

    pending = _latest_resubmission(submission)
    if pending is not None and pending.status != ResubmissionStatus.REJECTED:
        raise ClaimAssemblyBlocked(
            [
                "INVALID_STATE_TRANSITION: Claim is not in a resubmittable state "
                f"(latest resubmission status={pending.status})."
            ]
        )
    return submission


def _reassemble_for_resubmission(case: Case, submission: ClaimSubmission) -> ClaimSubmission:
    """SOW WP-78 p.45: "Reassemble ... a corrected claim" / "the corrected
    EclaimData is re-run through WP-71 to WP-75." Unlike
    `assemble_claim_submission` (which only ever creates a fresh `Scrubbing`
    row for a first submission), this recomputes the same upstream gates +
    WP-41 validation + Gross/Net onto the *existing*, already-`Rejected`
    `claim_submission` row — "only corrected fields change; unaffected
    content is preserved" (SOW Assumptions) means the row (and its
    `claim_id`) is reused, not replaced, so the resubmission is recognizably
    "the same claim, corrected" rather than a brand-new one."""
    blockers = _collect_upstream_blockers(case)
    if blockers:
        raise ClaimAssemblyBlocked(blockers)
    build_canonical_claim(case)

    net = sum((line.net_aed for line in case.service_lines.all()), Decimal("0"))
    submission.gross_aed = net
    submission.net_aed = net
    submission.save(update_fields=["gross_aed", "net_aed", "updated_at"])
    return submission


@transaction.atomic
def resubmit_claim_submission(
    case: Case,
    *,
    resubmission_type: str,
    comment: str,
    attachment_document_id: str | None = None,
    corrected_decision: str = PreAuthDecision.APPROVE,
    notes: str | None = None,
    actor=None,
) -> Resubmission:
    """WP-78 — API Spec §5.7 p.63 `POST /submission/resubmit`: "Resubmits a
    corrected claim, carrying the eClaimLink Resubmission.Type, a comment
    and any supporting attachment."

    Pipeline (SOW p.45 "Means & Area" + LLD §12.H p.119), mirroring
    `submit_claim_submission` (WP-75) exactly, plus the reassembly step and
    the `<Resubmission>` XML element:

        resubmittable? (Rejected, not already in flight)
            -> reassemble (recompute Gross/Net + upstream/WP-41 gates)
            -> re-scrub (WP-72, mandatory, same as first submission)
            -> render + sign (with the Resubmission element this time)
            -> envelope + persist a new `eclaim_payload`
            -> `resubmission` row created, status=Submitted
            -> `AuditAction.RESUBMISSION`

    Raises:
      - `ClaimAssemblyBlocked` (`INVALID_STATE_TRANSITION`) if the claim was
        never submitted, isn't currently `Rejected`, or a resubmission is
        already in flight; also (`VALIDATION_FAILED`) if `comment` is blank
        or `resubmission_type` isn't a valid `ResubmissionType` — API Spec
        §5.7 p.63 lists both as required (`comment`: "Mandatory — DHPO
        requires it").
      - `ClaimScrubBlocked` (`SCRUB_BLOCKED`) if the re-scrub still finds a
        Blocker finding — the correction didn't actually fix what the
        register cares about.
      - `transport.TransportUnavailable` if the (mocked) EDCH channel
        cannot be reached.

    `corrected_decision` (LLD §3.3.7 p.36 `resubmission.corrected_decision`,
    `preauth_decision` NOT NULL: "the reviewer's corrected outcome (Approve
    | Deny | Partial)"): genuinely ambiguous for this WP — that column/enum
    describes a *pre-authorization* decision, and none of the four documents
    explain why a *technical claim* resubmission (WP-78, not a pre-auth
    appeal) needs one. Defaults to `Approve`, read as "the reviewer approved
    sending this corrected claim" — the only reading consistent with the
    fact that a resubmission is happening at all. Documented in
    MOCK-DATA-LEDGER.md as an interpretation, not silently assumed;
    overridable by a future, more specific caller.
    """
    from apps.claim_submission.scrub import run_scrub
    from apps.claim_submission.signing import sign_claim_submission_xml
    from apps.claim_submission.transport import upload_transaction
    from apps.claim_submission.xml_builder import receiver_id_for_case, render_claim_submission_xml

    case = Case.objects.select_related(
        "tenant", "payer", "coverage", "coverage__tpa", "encounter", "visit"
    ).get(pk=case.pk)

    assert_claim_submission_eligibility(case, actor=actor)

    if not comment or not comment.strip():
        blockers = ["VALIDATION_FAILED: comment is required for a resubmission."]
        _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)
    if resubmission_type not in ResubmissionType.values:
        blockers = [f"VALIDATION_FAILED: resubmissionType must be one of {list(ResubmissionType.values)}."]
        _audit(AuditAction.CLAIM_ASSEMBLY_BLOCKED, case, actor=actor, detail="; ".join(blockers))
        raise ClaimAssemblyBlocked(blockers)

    submission = _resubmittable_submission(case)
    submission = _reassemble_for_resubmission(case, submission)

    # WP-72 — mandatory re-scrub of the corrected claim, exactly as at first
    # submission (see scrub.py's "WP-78 addendum" for why this no longer
    # wipes out WP-77's rejection-sourced findings).
    scrub_result = run_scrub(submission, actor=actor)
    if not scrub_result["passed"]:
        raise ClaimScrubBlocked(scrub_result)

    attachment_s3_key = _mock_attachment_s3_key(case, submission) if attachment_document_id else None
    resubmission = Resubmission(
        tenant_id=case.tenant_id,
        case=case,
        claim_submission=submission,
        status=ResubmissionStatus.SUBMITTED,
        corrected_decision=corrected_decision,
        notes=notes,
        resubmission_type=resubmission_type,
        comment=comment,
        attachment_s3_key=attachment_s3_key,
        submitted_at=timezone.now(),
    )

    # WP-73/74 — render (with the Resubmission element) then sign.
    xml_text = render_claim_submission_xml(case, submission, resubmission=resubmission)
    signature = sign_claim_submission_xml(xml_text, facility_license=case.tenant.facility_license)
    _audit(
        AuditAction.CLAIM_SIGNED,
        case,
        actor=actor,
        detail=f"claim_submission {submission.id} resubmission signed (ref={signature.reference}).",
    )

    # WP-75 — envelope + transmit (mock EDCH/DHPO). A fresh `eclaim_payload`
    # row per attempt (never overwriting the original) is what makes
    # `GET .../submission/attempts` (`submission_attempts` below) an
    # append-only attempt history, matching the API Spec's own "Attempts are
    # never amended or removed" (§5.7 p.63).
    upload_result = upload_transaction(xml_text)

    EclaimPayload.objects.create(
        tenant_id=case.tenant_id,
        claim_submission=submission,
        transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
        sender_id=case.tenant.facility_license,
        receiver_id=receiver_id_for_case(case, submission),
        payer_id=submission.payer.payer_code,
        xml_s3_key=_mock_xml_s3_key(case, submission),
        signature_ref=signature.reference,
    )

    resubmission.save()

    _audit(
        AuditAction.RESUBMISSION,
        case,
        actor=actor,
        detail=(
            f"claim_submission {submission.id} resubmitted as resubmission {resubmission.id} "
            f"(type={resubmission_type}, DHPO transaction reference {upload_result.transaction_reference})"
        ),
    )
    from apps.claim_submission.case_sync import sync_case_on_submit

    sync_case_on_submit(case, actor=actor, claim_submission_id=submission.id)
    return resubmission


def submission_attempts(case: Case) -> list[dict]:
    """API Spec §5.7 p.63 `GET .../submission/attempts`: "Every transmission
    attempt for this case — original and each resubmission — with its
    outcome ... Append-only." Reconstructed from `eclaim_payload` rows
    (one per attempt — WP-75's first submission, plus one more per
    `resubmit_claim_submission` call) ordered by `generated_at`, the same
    "the payload row *is* the transaction record" reasoning already used by
    `serializers.get_transactionReference`.

    Per-attempt `rejection` findings are a best-effort reconstruction: the
    LLD schema has no column tying a `scrub_finding` row to a specific
    attempt (only the two-way `submitted_at` split already documented in
    `serializers._rejection_sourced_findings`/scrub.py's WP-78 addendum), so
    findings are windowed here by attempt boundary (`[this attempt's
    generated_at, next attempt's generated_at)`), which is a closer
    approximation for >2 attempts than the 2-way split but still not a
    persisted, authoritative per-attempt attribution — documented in
    MOCK-DATA-LEDGER.md, not silently assumed exact.
    """
    from apps.claim_submission.scrub import map_db_severity_to_api
    from apps.claim_submission.signing import MOCK_SIGNING_ALGORITHM

    submission = (
        ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()
    )
    if submission is None:
        return []

    payloads = list(submission.eclaim_payloads.order_by("generated_at"))
    resubmissions = list(submission.resubmissions.order_by("submitted_at"))

    def _finding_dict(finding) -> dict:
        return {
            "ruleId": finding.brvr_rule_id,
            "severity": map_db_severity_to_api(finding.severity),
            "field": f"{finding.object}.{finding.element}" if finding.element else finding.object,
            "message": finding.message,
            "requiredFix": finding.fix,
            "value": None,
        }

    attempts: list[dict] = []
    for index, payload in enumerate(payloads):
        is_last = index == len(payloads) - 1
        resub = resubmissions[index - 1] if index > 0 and (index - 1) < len(resubmissions) else None

        if resub is not None:
            attempt_type = resub.resubmission_type
            outcome_status = resub.status  # Submitted | Acknowledged | Rejected
        else:
            attempt_type = "ORIGINAL"
            outcome_status = submission.status if is_last else ClaimSubmissionStatus.REJECTED

        rejection = None
        if outcome_status == (ResubmissionStatus.REJECTED if resub is not None else ClaimSubmissionStatus.REJECTED):
            window_start = payload.generated_at
            window_end = payloads[index + 1].generated_at if index + 1 < len(payloads) else None
            findings_qs = submission.scrub_findings.filter(created_at__gt=window_start)
            if window_end is not None:
                findings_qs = findings_qs.filter(created_at__lte=window_end)
            findings = list(findings_qs)
            rejection = {
                "rejectedAt": (resub.resolved_at if resub is not None else submission.acknowledged_at),
                "kind": "FAILED_UPLOAD",
                "findings": [_finding_dict(f) for f in findings],
                "rawReference": None,
            }
            if rejection["rejectedAt"] is not None:
                rejection["rejectedAt"] = rejection["rejectedAt"].isoformat()

        attempts.append(
            {
                "id": str(payload.id),
                "attemptNumber": index + 1,
                "type": attempt_type,
                "transactionReference": str(payload.id),
                "dispositionFlag": submission.disposition_flag,
                "submittedAt": (resub.submitted_at if resub is not None else submission.submitted_at).isoformat()
                if (resub.submitted_at if resub is not None else submission.submitted_at)
                else None,
                "outcome": (
                    "SUBMITTED_ACKNOWLEDGED"
                    if outcome_status in (ClaimSubmissionStatus.ACKNOWLEDGED, ResubmissionStatus.ACKNOWLEDGED)
                    else ("REJECTED" if rejection is not None else "SUBMITTED")
                ),
                "rejection": rejection,
                "signature": {
                    "signerLicenceId": payload.sender_id,
                    "signedAt": payload.generated_at.isoformat(),
                    "algorithm": MOCK_SIGNING_ALGORITHM,
                }
                if payload.signature_ref
                else None,
                # No dedicated `eclaim_payload` column carries a per-request
                # correlation id (checked LLD §3.3.7 p.34 directly) — only
                # the ad hoc, per-*error-response* `correlationId` (§3.11)
                # exists anywhere in this codebase, and that is generated at
                # response time, not persisted. Documented gap, not lost
                # data — same situation as `rawReference` above.
                "correlationId": None,
            }
        )
    return attempts

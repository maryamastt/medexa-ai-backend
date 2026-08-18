"""
Group H API — WP-71 (assembly) through WP-78 (resubmission). See
apps/claim_submission/README.md for phase status and
apps/claim_submission/MOCK-DATA-LEDGER.md for what's real vs. a documented
stand-in. All API Spec §5.7 operations are now wired: scrub, preview,
submission, and (WP-78) resubmit/attempts. WP-76/WP-77 (acknowledgement/
rejection capture) have no dedicated endpoint in the spec — see
services.capture_acknowledgement/capture_rejection's own docstrings.

`POST /v1/cases/{caseId}/submission` now matches the real API Spec §5.7
p.62 contract: "Scrubs, generates the XML, signs it with the facility's
KMS key and transmits to DHPO via EDCH (WP-73…WP-75)" — WP-73/74/75 all
exist now, so `services.submit_claim_submission` is called directly (no
more temporary dev-trigger; see MOCK-DATA-LEDGER.md item #9 for the
history). It returns `202 Accepted` with an `OperationStatus`-shaped body,
same as the spec, with one honest difference: since there is no real
async execution engine (Step Functions/queue) behind this yet, the mocked
scrub->sign->transmit pipeline runs to completion inline, so `status` is
always reported as the terminal `SUCCEEDED` rather than `PENDING`/
`RUNNING` — there is no separate status resource to poll (`statusUrl` is
therefore `null`). `If-Match` (optimistic concurrency, §3.7) and true
replay-safe `Idempotency-Key` caching (§3.6 — persisted 24h, `409
IDEMPOTENCY_KEY_CONFLICT` on a differing replay body) are accepted as
headers but not yet enforced: no app in this codebase implements either
convention yet, a pre-existing, platform-wide gap tracked in
MOCK-DATA-LEDGER.md, not something this endpoint alone can close. What
*is* enforced here, because the spec calls it out by name, is the
substantive guarantee both conventions exist to protect: "a retried
submission must never produce a duplicate claim" — `submit_claim_submission`
raises `422 INVALID_STATE_TRANSITION` once a submission has left
`Scrubbing`, so a second `POST` can never transmit twice.

`GET .../submission/preview` matches the real spec shape (API Spec §5.7
p.62, WP-73): the generated `Claim.Submission` XML, `application/xml`
by default or `{xml, generatedAt, dispositionFlag}` when the client sends
`Accept: application/json`.
"""
from __future__ import annotations

import uuid

from django.conf import settings
from django.http import HttpResponse
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claim_submission.errors import blocked_response, error_response, scrub_blocked_response
from apps.claim_submission.exceptions import ClaimAssemblyBlocked, ClaimScrubBlocked
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.scrub import run_scrub
from apps.claim_submission.serializers import ClaimSubmissionSerializer, serialize_scrub_result
from apps.claim_submission.services import (
    assert_claim_submission_eligibility,
    open_documentation_query_blockers,
    preview_claim_submission_xml,
    resubmit_claim_submission,
    submission_attempts,
    submit_claim_submission,
)
from apps.claim_submission.transport import TransportUnavailable
from apps.claims.models import Case
from apps.common.nesting import get_profile, require_parent
from apps.common.tenancy import set_tenant_context
from apps.encounters.gates import EligibilityGateError


def _latest_submission(case: Case) -> ClaimSubmission | None:
    return ClaimSubmission.objects.filter(tenant_id=case.tenant_id, case=case).order_by("-created_at").first()


def _not_found(message: str) -> Response:
    return error_response("NOT_FOUND", message, status_code=status.HTTP_404_NOT_FOUND)


def _ensure_reviewer(request, tenant):
    """Best-effort actor resolution — mirrors apps.reconciliation.views._ensure_reviewer
    so a missing/anonymous session still records a stable audit actor rather
    than crashing the assembly pipeline.

    `app_user.tenant_id` is NOT NULL (LLD §3.3.1), so the anonymous fallback
    must be created against the parent case's tenant — never as a global,
    tenant-less row.
    """
    profile = get_profile(request)
    if profile is not None:
        return profile

    from django.contrib.auth import get_user_model

    user_model = get_user_model()
    set_tenant_context(tenant.id)
    profile, _ = user_model.objects.get_or_create(
        email="system@medexa.local",
        tenant=tenant,
        defaults={
            "display_name": "System Reviewer",
            "cognito_sub": f"local:system-{uuid.uuid4()}",
        },
    )
    return profile


class ClaimSubmissionPreviewView(APIView):
    """GET /v1/cases/{caseId}/submission/preview — API Spec §5.7 p.62: "the
    generated Claim.Submission XML ... exactly as it would be transmitted —
    the outbound payload panel in the UI." Always unsigned (WP-74 only
    signs at submission); never persists a `claim_submission` or
    `eclaim_payload` row.

    `Response 200 application/xml, or application/json with
    {xml, generatedAt, dispositionFlag} when Accept is JSON` (verbatim from
    the spec) — content negotiation is done directly off the `Accept`
    header rather than DRF's renderer machinery, since this is the one
    endpoint in this app whose default representation isn't JSON.
    """

    @extend_schema(tags=["claim-submission"])
    def get(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        try:
            xml_text, submission = preview_claim_submission_xml(case)
        except ClaimAssemblyBlocked as exc:
            return blocked_response(exc, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except ValueError as exc:
            # Our own draft-XSD validation rejected the render (see
            # xml_builder.render_claim_submission_xml) — a structural bug in
            # the mapping, not a claim-data problem, but still 422 so a
            # caller doesn't mistake it for a 5xx platform failure.
            return error_response("VALIDATION_FAILED", str(exc), status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)

        if "application/json" in request.META.get("HTTP_ACCEPT", ""):
            return Response(
                {
                    "xml": xml_text,
                    "generatedAt": timezone.now().isoformat(),
                    "dispositionFlag": submission.disposition_flag,
                }
            )
        return HttpResponse(xml_text, content_type="application/xml")


class ClaimSubmissionView(APIView):
    """
    GET  /v1/cases/{caseId}/submission — current submission state (API Spec
         §5.7 p.62 `Submission` schema).
    POST /v1/cases/{caseId}/submission — WP-71…75: scrub, generate the XML,
         sign it, and transmit to DHPO via EDCH (API Spec §5.7 p.62). See
         the module docstring for exactly which spec conventions
         (`If-Match`, replay-safe `Idempotency-Key`) are and aren't
         enforced yet.
    """

    @extend_schema(tags=["claim-submission"], responses={200: ClaimSubmissionSerializer})
    def get(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        submission = _latest_submission(case)
        if submission is None:
            return _not_found("No claim submission for this case yet.")
        return Response(ClaimSubmissionSerializer(submission).data)

    @extend_schema(tags=["claim-submission"], request=None)
    def post(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        actor = _ensure_reviewer(request, case.tenant)
        try:
            # Preflight outside the service transaction so a fail-closed
            # decision retains the same append-only blocked audit behavior.
            assert_claim_submission_eligibility(case, actor=actor)
            submission = submit_claim_submission(case, actor=actor)
        except EligibilityGateError as exc:
            return Response(exc.detail, status=exc.status_code)
        except ClaimAssemblyBlocked as exc:
            return blocked_response(exc, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except ClaimScrubBlocked as exc:
            return scrub_blocked_response(exc, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except TransportUnavailable as exc:
            return error_response(
                "DEPENDENCY_UNAVAILABLE", str(exc), status_code=status.HTTP_503_SERVICE_UNAVAILABLE
            )

        # OperationStatus (API Spec §3.10 p.21) — see module docstring for
        # why `status` is always the terminal SUCCEEDED and `statusUrl` is
        # null: the mocked pipeline behind this runs synchronously, there
        # is no real async job to poll.
        operation_id = str(uuid.uuid4())
        response = Response(
            {
                "operationId": operation_id,
                "status": "SUCCEEDED",
                "resource": request.path,
                "statusUrl": None,
                "submittedAt": (submission.submitted_at or timezone.now()).isoformat(),
                "result": ClaimSubmissionSerializer(submission).data,
            },
            status=status.HTTP_202_ACCEPTED,
        )
        response["Location"] = request.path
        if getattr(settings, "CLAIM_SUBMISSION_AUTO_POLL_OUTCOME", False):
            from apps.claim_submission.tasks import enqueue_outcome_poll

            enqueue_outcome_poll(case, prefer="ack")
        return response


class ClaimSubmissionScrubView(APIView):
    """
    GET  /v1/cases/{caseId}/submission/scrub — last persisted `ScrubResult`
         (API Spec §5.7 p.61), reconstructed from `scrub_finding` rows.
    POST /v1/cases/{caseId}/submission/scrub — WP-72: run the BRVR checks
         this module implements against the case's current `claim_submission`
         and persist the result (replacing any prior findings). Matches the
         real spec endpoint, including the `QUERY_OPEN` gate (§5.7 p.60:
         "Both `POST /submission/scrub` and `POST /submission` ... refuse a
         case with an unresolved documentation query").
    """

    @extend_schema(tags=["claim-submission"])
    def get(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        submission = _latest_submission(case)
        if submission is None:
            return _not_found("No claim submission for this case yet.")
        return Response(serialize_scrub_result(submission))

    @extend_schema(tags=["claim-submission"], request=None)
    def post(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        submission = _latest_submission(case)
        if submission is None:
            return _not_found("No claim submission for this case yet. Assemble it first (POST .../submission).")

        query_blockers = open_documentation_query_blockers(case)
        if query_blockers:
            return blocked_response(
                ClaimAssemblyBlocked(query_blockers), status_code=status.HTTP_422_UNPROCESSABLE_ENTITY
            )

        actor = _ensure_reviewer(request, case.tenant)
        result = run_scrub(submission, actor=actor)
        return Response(result)


class ClaimSubmissionResubmitView(APIView):
    """POST /v1/cases/{caseId}/submission/resubmit — API Spec §5.7 p.63,
    WP-78: reassemble, re-scrub, re-sign and retransmit a corrected
    `Rejected` claim, carrying the eClaimLink `Resubmission.Type`, a
    mandatory `comment`, and an optional `attachmentDocumentId`.

    Same `202 Accepted` + `OperationStatus` shape as `POST /submission`
    (module docstring explains why `status` is always the terminal
    `SUCCEEDED` here too — no real async execution engine exists yet).
    """

    @extend_schema(tags=["claim-submission"], request=None)
    def post(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        actor = _ensure_reviewer(request, case.tenant)
        body = request.data if isinstance(request.data, dict) else {}

        try:
            assert_claim_submission_eligibility(case, actor=actor)
            resubmission = resubmit_claim_submission(
                case,
                resubmission_type=body.get("resubmissionType"),
                comment=body.get("comment"),
                attachment_document_id=body.get("attachmentDocumentId"),
                actor=actor,
            )
        except EligibilityGateError as exc:
            return Response(exc.detail, status=exc.status_code)
        except ClaimAssemblyBlocked as exc:
            return blocked_response(exc, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except ClaimScrubBlocked as exc:
            return scrub_blocked_response(exc, status_code=status.HTTP_422_UNPROCESSABLE_ENTITY)
        except TransportUnavailable as exc:
            return error_response(
                "DEPENDENCY_UNAVAILABLE", str(exc), status_code=status.HTTP_503_SERVICE_UNAVAILABLE
            )

        submission = resubmission.claim_submission
        operation_id = str(uuid.uuid4())
        response = Response(
            {
                "operationId": operation_id,
                "status": "SUCCEEDED",
                "resource": request.path,
                "statusUrl": None,
                "submittedAt": resubmission.submitted_at.isoformat(),
                "result": ClaimSubmissionSerializer(submission).data,
            },
            status=status.HTTP_202_ACCEPTED,
        )
        response["Location"] = request.path
        if getattr(settings, "CLAIM_SUBMISSION_AUTO_POLL_OUTCOME", False):
            from apps.claim_submission.tasks import enqueue_outcome_poll

            enqueue_outcome_poll(case, prefer="ack")
        return response


class ClaimSubmissionAttemptsView(APIView):
    """GET /v1/cases/{caseId}/submission/attempts — API Spec §5.7 p.63:
    "Every transmission attempt for this case — original and each
    resubmission — with its outcome. The financial audit trail for the
    claim (LLD §8.8)." Response shape is `CollectionResponse<SubmissionAttempt>`
    per the spec; `services.submission_attempts` builds the list (see its
    docstring for the per-attempt reconstruction caveats)."""

    @extend_schema(tags=["claim-submission"])
    def get(self, request, claim_id=None):
        case = require_parent(Case, claim_id)
        attempts = submission_attempts(case)
        return Response({"data": attempts})

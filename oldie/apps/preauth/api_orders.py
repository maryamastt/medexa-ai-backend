"""API Spec §5.6 Pre-Authorization — order-scoped (WP-173)."""

from __future__ import annotations

from uuid import UUID, uuid4

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.encounters.models import ServiceOrder
from apps.preauth.fsm import IllegalTransition
from apps.preauth.hitl import HitlCommand, apply_hitl
from apps.preauth.models import AuthorizationRequest
from apps.preauth.pipeline import OrderNotFound, assess_order
from apps.preauth.submit import SubmitCommand, submit_authorization
from apps.preauth.types import AssessResult


def _tenant_id(request: Request, body: dict) -> UUID:
    raw = (
        request.headers.get("X-Tenant-Id")
        or body.get("tenantId")
        or getattr(getattr(request, "user", None), "tenant_id", None)
    )
    if not raw:
        raise ValueError("tenantId required")
    return UUID(str(raw))


def _actor(request: Request) -> str:
    user = getattr(request, "user", None)
    if user is not None and getattr(user, "is_authenticated", False):
        return str(getattr(user, "email", None) or user.pk)
    return str(request.headers.get("X-Actor") or "system")


def _corr(request: Request) -> str:
    return str(request.headers.get("X-Correlation-Id") or uuid4())


def _assess_to_api(result: AssessResult) -> dict:
    return {
        "id": str(result.authorization_request_id),
        "orderId": str(result.order_id),
        "correlationId": result.correlation_id,
        "requirement": result.step1.requirement,
        "recommendation": result.recommendation.value,
        "reviewStatus": result.review_status,
        "submissionStatus": result.submission_status,
        "releaseState": result.release_state,
        "approvalLikelihood": result.score.approval_likelihood,
        "readinessScore": result.score.readiness,
        "topFactors": list(result.score.top_factors),
        "missingDocuments": list(result.missing_documents),
        "ruleOutcome": result.rules.overall_outcome,
        "citations": [
            {
                "source": c.source,
                "code": c.code,
                "outcome": c.outcome,
                "text": c.text,
                "layer": c.layer,
                "ruleId": str(c.rule_id) if c.rule_id else None,
                "rulesetVersion": c.ruleset_version,
            }
            for c in result.rules.citations
        ],
        "narrative": {
            "text": result.narrative.text,
            "unavailable": result.narrative.unavailable,
            "modelInvocationId": (
                str(result.narrative.model_invocation_id)
                if result.narrative.model_invocation_id
                else None
            ),
            "excerpts": list(result.narrative.cited_excerpts),
        },
        "policyRef": result.step1.policy_ref,
        "step1Reason": result.step1.reason,
        "payerCode": result.snapshot.payer_code,
        "serviceCode": result.snapshot.service_code,
    }


class AuthorizationRequirementView(APIView):
    """GET /orders/{orderId}/authorization/requirement — Step 1 only."""

    def get(self, request: Request, order_id: UUID) -> Response:
        from apps.preauth.snapshot import freeze_order
        from apps.preauth.step1_discovery import discover_requirement

        try:
            tenant_id = _tenant_id(request, {})
            snap = freeze_order(tenant_id=tenant_id, order_id=order_id)
            step1 = discover_requirement(snap)
            return Response(
                {
                    "orderId": str(order_id),
                    "requirement": step1.requirement,
                    "policyRef": step1.policy_ref,
                    "requiredDocs": list(step1.required_docs),
                    "reason": step1.reason,
                    "payerCode": snap.payer_code,
                    "serviceCode": snap.service_code,
                }
            )
        except (ValueError, OrderNotFound) as exc:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": str(exc)}},
                status=404,
            )


class AuthorizationAssessView(APIView):
    """POST /orders/{orderId}/authorization/assess — WP-61…67 (Async)."""

    def post(self, request: Request, order_id: UUID) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            actor = _actor(request)
            correlation_id = _corr(request)
            near_sla_breach = bool(body.get("nearSlaBreach"))
            include_narrative = body.get("includeNarrative", True)

            from apps.common.models import AsyncOperation
            from apps.preauth.tasks import run_preauth_assessment_task

            # Open a pending async operation
            operation = AsyncOperation.open(
                tenant_id=tenant_id,
                kind="PREAUTH_ASSESSMENT",
                resource_url=f"/v1/orders/{order_id}/authorization",
                status_path=f"/v1/orders/{order_id}/operations",
            )

            # Enqueue the Celery task
            run_preauth_assessment_task.delay(
                tenant_id=str(tenant_id),
                order_id=str(order_id),
                actor=actor,
                correlation_id=correlation_id,
                near_sla_breach=near_sla_breach,
                include_narrative=include_narrative,
                operation_id=str(operation.id),
            )

            return Response(
                {
                    "operationId": operation.operation_ref,
                    "status": operation.status,
                    "statusUrl": operation.status_url,
                    "resourceUrl": operation.resource_url,
                },
                status=status.HTTP_202_ACCEPTED,
            )
        except OrderNotFound as exc:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": str(exc)}},
                status=404,
            )
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )


class OperationStatusView(APIView):
    """GET /orders/{orderId}/operations/{operationId} — Polling endpoint."""

    def get(self, request: Request, order_id: UUID, operation_id: str) -> Response:
        try:
            tenant_id = _tenant_id(request, {})
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )

        from apps.common.models import AsyncOperation
        operation = AsyncOperation.objects.filter(
            tenant_id=tenant_id, operation_ref=operation_id
        ).first()

        if not operation:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Operation not found"}},
                status=404,
            )

        response_data = {
            "operationId": operation.operation_ref,
            "status": operation.status,
            "statusUrl": operation.status_url,
            "resourceUrl": operation.resource_url,
        }

        if operation.result:
            response_data["result"] = operation.result
        if operation.error:
            response_data["error"] = operation.error

        return Response(response_data)


class AuthorizationDetailView(APIView):
    """GET /orders/{orderId}/authorization — current AuthorizationRequest."""

    def get(self, request: Request, order_id: UUID) -> Response:
        try:
            tenant_id = _tenant_id(request, {})
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )
        order = ServiceOrder.objects.filter(
            tenant_id=tenant_id, id=order_id
        ).first()
        if order is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Order not found"}},
                status=404,
            )
        auth = order.auth_request
        if auth is None:
            auth = (
                AuthorizationRequest.objects.filter(
                    tenant_id=tenant_id, service_order_id=order_id
                )
                .order_by("-created_at")
                .first()
            )
        if auth is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "No authorization yet"}},
                status=404,
            )
        citations = list(
            auth.rule_layer_results.select_related("rule").values(
                "layer", "outcome", "reason", "rule_id"
            )
        )
        return Response(
            {
                "id": str(auth.id),
                "orderId": str(order_id),
                "requirement": auth.requirement,
                "reviewStatus": auth.review_status,
                "submissionStatus": auth.submission_status,
                "payerDecision": auth.payer_decision,
                "approvalLikelihood": auth.approval_likelihood,
                "topFactors": auth.top_factors,
                "missingDocuments": auth.missing_documents,
                "citations": citations,
                "fhirClaimResponseId": auth.fhir_claimresponse_id,
                "releaseState": order.release_state,
            }
        )


class AuthorizationReviewView(APIView):
    """
    POST /orders/{orderId}/authorization/review — PA-5 HITL.
    Body: { action: accept|override|escalate, note?, overrideRecommendation? }
    """

    def post(self, request: Request, order_id: UUID) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            result = apply_hitl(
                HitlCommand(
                    tenant_id=tenant_id,
                    order_id=order_id,
                    actor=_actor(request),
                    correlation_id=_corr(request),
                    action=str(body.get("action") or ""),
                    note=str(body.get("note") or ""),
                    override_recommendation=body.get("overrideRecommendation"),
                )
            )
            return Response(
                {
                    "id": str(result.authorization_request_id),
                    "orderId": str(order_id),
                    "action": result.action,
                    "reviewStatus": result.review_status,
                    "submissionStatus": result.submission_status,
                    "agentRecommendation": result.agent_recommendation,
                    "divergenceRecorded": result.divergence_recorded,
                }
            )
        except LookupError as exc:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": str(exc)}},
                status=404,
            )
        except (IllegalTransition, ValueError) as exc:
            return Response(
                {"error": {"code": "ILLEGAL_TRANSITION", "message": str(exc)}},
                status=409,
            )


class AuthorizationSubmitView(APIView):
    """
    POST /orders/{orderId}/authorization/submit — PA-6/7.
    Header: Idempotency-Key (required). Approval ≠ transmit.
    """

    def post(self, request: Request, order_id: UUID) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        idem = (
            request.headers.get("Idempotency-Key")
            or body.get("idempotencyKey")
            or ""
        )
        try:
            tenant_id = _tenant_id(request, body)
            result = submit_authorization(
                SubmitCommand(
                    tenant_id=tenant_id,
                    order_id=order_id,
                    actor=_actor(request),
                    correlation_id=_corr(request),
                    idempotency_key=str(idem),
                    disposition=str(body.get("disposition") or "PRODUCTION"),
                )
            )
            code = status.HTTP_200_OK if result.duplicate else status.HTTP_201_CREATED
            if result.scrub_blocked:
                code = status.HTTP_422_UNPROCESSABLE_ENTITY
            return Response(
                {
                    "id": str(result.authorization_request_id),
                    "orderId": str(order_id),
                    "submissionStatus": result.submission_status,
                    "claimFhirId": result.claim_fhir_id,
                    "railRef": result.rail_ref,
                    "scrubBlocked": result.scrub_blocked,
                    "duplicate": result.duplicate,
                    "error": result.error,
                },
                status=code,
            )
        except LookupError as exc:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": str(exc)}},
                status=404,
            )
        except IllegalTransition as exc:
            return Response(
                {"error": {"code": "ILLEGAL_TRANSITION", "message": str(exc)}},
                status=409,
            )
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )


class LiveDemoPipelineView(APIView):
    """
    POST /v1/demo/run-live-pipeline/

    Triggers the full 5-Agent live RCM pipeline asynchronously.
    No authentication required for demo — uses mock login context.

    Body (optional):
        { "scenario": "DEMO-PA-DOC-REQ", "tenantId": "<uuid>" }

    Returns 202 Accepted with an operationId to poll for real-time status.
    """

    def post(self, request: Request) -> Response:
        import threading
        from apps.accounts.models import Tenant
        from apps.common.models import AsyncOperation
        from apps.common.live_tasks import execute_live_rcm_pipeline

        body = request.data if isinstance(request.data, dict) else {}
        scenario = str(body.get("scenario") or "DEMO-PA-DOC-REQ")

        tenant_id = None
        try:
            raw_id = _tenant_id(request, body)
            if Tenant.objects.filter(id=raw_id).exists():
                tenant_id = raw_id
        except Exception:
            pass

        if not tenant_id:
            tenant, _ = Tenant.objects.get_or_create(
                slug="live-rcm-demo", defaults={"name": "Live RCM Demo"}
            )
            tenant_id = tenant.id

        operation = AsyncOperation.open(
            tenant_id=tenant_id,
            kind="LIVE_RCM_PIPELINE",
            resource_url="/v1/demo/result/",
            status_path="/v1/demo/status",
        )

        # Execute in background daemon thread (serverless & container safe)
        def _bg_run():
            try:
                execute_live_rcm_pipeline(
                    tenant_id=str(tenant_id),
                    scenario=scenario,
                    operation_id=str(operation.id),
                )
            except Exception as e:
                import logging
                logging.getLogger(__name__).exception("Background live pipeline error: %s", e)

        t = threading.Thread(target=_bg_run, daemon=True)
        t.start()

        return Response(
            {
                "operationId": operation.operation_ref,
                "status": operation.status,
                "statusUrl": operation.status_url,
                "scenario": scenario,
                "message": "Live 5-Agent pipeline started. Poll statusUrl for real-time updates.",
            },
            status=status.HTTP_202_ACCEPTED,
        )


class LiveDemoStatusView(APIView):
    """
    GET /v1/demo/status/<operation_id>/

    Polls the status of a running live demo pipeline operation.
    Returns the full per-agent step result once completed.
    """

    def get(self, request: Request, operation_id: str) -> Response:
        from apps.common.models import AsyncOperation

        operation = AsyncOperation.objects.filter(operation_ref=operation_id).first()
        if not operation:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Operation not found"}},
                status=404,
            )

        resp = {
            "operationId": operation.operation_ref,
            "status": operation.status,
            "statusUrl": operation.status_url,
        }
        if operation.result:
            resp["result"] = operation.result
        if operation.error:
            resp["error"] = operation.error

        return Response(resp)

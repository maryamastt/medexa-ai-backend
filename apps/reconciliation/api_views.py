"""
§5.8 Reconciliation endpoints.

    GET  /api/remittances                          reconciliation:read
    GET  /api/remittances/{remittanceId}           reconciliation:read
    POST /api/remittances/ingest                   reconciliation:write
    GET  /api/remittances/ingest/status/{opId}     reconciliation:read
    GET  /api/cases/{caseId}/reconciliation        reconciliation:read
    POST /api/cases/{caseId}/reconciliation/post   reconciliation:write
    GET  /api/variances                            reconciliation:read
    POST /api/variances/{varianceId}/resolve       reconciliation:write

Every response goes out through SpecApiView, so it is camelCase, errors use the
§3.11 envelope with a §3.13 code, and single-resource reads carry an ETag.
"""
from __future__ import annotations

import logging
import uuid

from django.db.models import Q
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.models import Case
from apps.common.api import (
    ApiError,
    ErrorCode,
    SpecApiView,
    accepted,
    check_if_match,
    idempotent_call,
    operation_status_body,
    paginate,
)
from apps.common.enums import InvestigationStatus, VarianceStatus
from apps.common.models import AsyncOperation
from apps.common.nesting import require_actor
from apps.reconciliation.models import Reconciliation, Remittance, Variance
from apps.reconciliation.services import (
    post_payment,
    resolve_variance,
    route_to_appeal,
)
from apps.reconciliation.tasks import ingest_remittance_task
from apps.reconciliation.api_serializers import (
    IngestRequestSerializer,
    ReconciliationSerializer,
    RemittanceSerializer,
    ResolveVarianceRequestSerializer,
    VarianceSerializer,
)

logger = logging.getLogger(__name__)

READ = "reconciliation:read"
WRITE = "reconciliation:write"


def _tenant_id(request):
    user = getattr(request, "user", None)
    return getattr(user, "tenant_id", None)


def _is_uuid(value) -> bool:
    try:
        uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        return False
    return True


def _scoped(model, request):
    """Tenant scoping in the ORM on top of RLS — belt and braces, and it keeps
    the queryset correct when a management command runs outside a request."""
    qs = model.objects.all()
    tenant_id = _tenant_id(request)
    return qs.filter(tenant_id=tenant_id) if tenant_id else qs


def _case_for(request, case_id):
    """Resolve by the human case_ref the spec uses ("CLM-1042"), else by pk."""
    qs = _scoped(Case, request)
    case = qs.filter(case_ref=case_id).first()
    if case is None and _is_uuid(case_id):
        # Guarded rather than caught: filtering a UUID column by a non-UUID
        # string raises Django's ValidationError at queryset evaluation, which
        # escaped as a 500 for every unknown case reference.
        case = qs.filter(pk=case_id).first()
    if case is None:
        raise ApiError(ErrorCode.NOT_FOUND, f"No case {case_id}.")
    return case


def _reconciliation_for_case(request, case):
    recon = (
        _scoped(Reconciliation, request)
        .filter(case=case)
        .select_related("case", "payer", "remittance")
        .order_by("-created_at")
        .first()
    )
    if recon is None:
        raise ApiError(
            ErrorCode.NOT_FOUND, "No remittance has been received for this claim yet."
        )
    return recon


def _apply_filters(qs, request, allowed: dict[str, str], skip: set[str] = frozenset()):
    """§3.5 — allow-listed filters only; a typo must never silently widen the set."""
    for key, value in request.query_params.items():
        if not key.startswith("filter[") or key in skip:
            continue
        inner = key[len("filter[") : -1] if key.endswith("]") else key
        field, _, op = inner.partition("][")
        if field not in allowed:
            raise ApiError(
                ErrorCode.INVALID_FILTER_FIELD, f"Field is not filterable here: {field}"
            )
        lookup = allowed[field]
        if op:
            if op not in ("gte", "gt", "lte", "lt", "ne", "in", "contains"):
                raise ApiError(ErrorCode.INVALID_FILTER_FIELD, f"Unsupported operator: {op}")
            if op == "ne":
                qs = qs.exclude(**{lookup: value})
                continue
            if op == "in":
                qs = qs.filter(**{f"{lookup}__in": value.split(",")})
                continue
            qs = qs.filter(**{f"{lookup}__{op}": value})
        else:
            qs = qs.filter(**{lookup: value})
    return qs


def _apply_sort(qs, request, allowed: dict[str, str], default: str):
    raw = request.query_params.get("sort") or default
    ordering = []
    for term in raw.split(","):
        term = term.strip()
        if not term:
            continue
        descending = term.startswith("-")
        field = term[1:] if descending else term
        if field not in allowed:
            raise ApiError(ErrorCode.INVALID_SORT_FIELD, f"Field is not sortable here: {field}")
        ordering.append(("-" if descending else "") + allowed[field])
    # §3.5: every sort is tie-broken by resource id so paging cannot repeat or
    # skip rows that share a sort value.
    ordering.append("-id")
    return qs.order_by(*ordering)


class RemittanceListView(SpecApiView, APIView):
    """GET /api/remittances — received advices, grouped into the payer's view."""

    required_scopes = {"GET": READ}

    FILTERS = {
        "payerId": "claim_submission__payer_id",
        "settlementDate": "date_settlement",
        "paymentReference": "payment_reference",
        "status": "parse_status",
    }
    SORTS = {"settlementDate": "date_settlement", "receivedAt": "received_at"}

    def get(self, request):
        qs = (
            _scoped(Remittance, request)
            .select_related("claim_submission", "claim_submission__payer")
            .prefetch_related("lines__denial_code")
        )
        qs = _apply_filters(qs, request, self.FILTERS)

        # The LLD stores one row per settled claim; the spec's resource is the
        # batch the payer sent. Page over one head row per payment reference so
        # a 25-item page is 25 remittances, not 25 slices of three of them.
        heads = qs.order_by("payment_reference", "received_at", "id").distinct(
            "payment_reference"
        )
        qs = _apply_sort(
            qs.filter(id__in=heads.values("id")), request, self.SORTS, default="-receivedAt"
        )
        return paginate(self, qs, _GroupedRemittanceSerializer, request)


class _GroupedRemittanceSerializer(RemittanceSerializer):
    """Adapts a single head row into the group RemittanceSerializer expects."""

    def to_representation(self, head):
        siblings = list(
            Remittance.objects.filter(
                tenant_id=head.tenant_id, payment_reference=head.payment_reference
            ).select_related("claim_submission", "claim_submission__payer")
        )
        return super().to_representation(siblings or [head])


class RemittanceDetailView(SpecApiView, APIView):
    """GET /api/remittances/{remittanceId}."""

    required_scopes = {"GET": READ}

    def get(self, request, remittance_id=None):
        head = (
            _scoped(Remittance, request)
            .select_related("claim_submission", "claim_submission__payer")
            .filter(pk=remittance_id)
            .first()
        )
        if head is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No remittance {remittance_id}.")
        group = list(
            _scoped(Remittance, request)
            .filter(payment_reference=head.payment_reference)
            .select_related("claim_submission", "claim_submission__payer")
            .prefetch_related("lines__denial_code")
        )
        return self.etag_response(RemittanceSerializer(group).data, head)


class RemittanceIngestView(SpecApiView, APIView):
    """POST /api/remittances/ingest — 202 Accepted with an OperationStatus."""

    required_scopes = {"POST": WRITE}

    def post(self, request):
        actor = require_actor(request)
        tenant_id = _tenant_id(request) or actor.tenant_id
        # §5.8: "Idempotency-Key required."
        return idempotent_call(
            request,
            tenant_id=tenant_id,
            operation=lambda: self._ingest(request, tenant_id),
        )

    def _ingest(self, request, tenant_id):
        body = IngestRequestSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        payload = body.validated_data["payload"]
        replay_requested = body.validated_data["source"] == "REPLAY"

        if not replay_requested:
            transaction_reference = (payload.get("transaction_reference") or "").strip()
            if transaction_reference and Remittance.objects.filter(
                tenant_id=tenant_id, transaction_reference=transaction_reference
            ).exists():
                raise ApiError(
                    ErrorCode.DUPLICATE_RESOURCE,
                    f"Transaction {transaction_reference} has already been ingested.",
                )

        operation = AsyncOperation.open(
            tenant_id=tenant_id,
            kind="remittance.ingest",
            resource_url="/api/remittances",
            status_path="/api/remittances/ingest/status",
        )
        try:
            ingest_remittance_task.delay(
                str(operation.id), str(tenant_id), payload, replay=replay_requested
            )
        except Exception as exc:  # noqa: BLE001 — kombu/celery raise many types
            # An unreachable broker is a dependency being down (§3.13
            # DEPENDENCY_UNAVAILABLE), not a bug in the request. Returning a
            # 500 stack trace told the caller nothing and left the operation
            # sitting at PENDING forever, so nothing would ever reconcile it.
            logger.exception("Could not enqueue remittance ingest %s", operation.operation_ref)
            operation.fail("DEPENDENCY_UNAVAILABLE", str(exc))
            raise ApiError(
                ErrorCode.DEPENDENCY_UNAVAILABLE,
                "The ingestion queue is unavailable. The advice was not accepted; retry.",
            ) from exc
        operation.refresh_from_db()
        return accepted(operation)


class RemittanceIngestStatusView(SpecApiView, APIView):
    """GET /api/remittances/ingest/status/{operationId} — §3.10 status resource."""

    required_scopes = {"GET": READ}

    def get(self, request, operation_id=None):
        operation = AsyncOperation.objects.filter(
            operation_ref=operation_id, tenant_id=_tenant_id(request)
        ).first()
        if operation is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No operation {operation_id}.")
        return Response(operation_status_body(operation))


class CaseReconciliationView(SpecApiView, APIView):
    """GET /api/cases/{caseId}/reconciliation."""

    required_scopes = {"GET": READ}

    def get(self, request, case_id=None):
        case = _case_for(request, case_id)
        recon = _reconciliation_for_case(request, case)
        return self.etag_response(ReconciliationSerializer(recon).data, recon)


class CaseReconciliationPostView(SpecApiView, APIView):
    """POST /api/cases/{caseId}/reconciliation/post — WP-83."""

    required_scopes = {"POST": WRITE}

    def post(self, request, case_id=None):
        actor = require_actor(request)
        return idempotent_call(
            request,
            tenant_id=_tenant_id(request),
            operation=lambda: self._post(request, case_id, actor),
        )

    def _post(self, request, case_id, actor):
        case = _case_for(request, case_id)
        recon = _reconciliation_for_case(request, case)

        # §5.8: "Headers If-Match required."
        check_if_match(request, recon, required=True)

        if recon.remittance_id is None:
            raise ApiError(
                ErrorCode.INVALID_STATE_TRANSITION,
                "No remittance has been received for this claim yet.",
            )
        if recon.posted_at:
            raise ApiError(
                ErrorCode.INVALID_STATE_TRANSITION,
                "This reconciliation has already been posted.",
            )

        recon = post_payment(recon.remittance, reviewer=actor, note=request.data.get("note") or "")
        recon.refresh_from_db()
        return self.etag_response(ReconciliationSerializer(recon).data, recon)


class VarianceListView(SpecApiView, APIView):
    """GET /api/variances — the worklist, largest exposure first."""

    required_scopes = {"GET": READ}

    FILTERS = {
        "payerId": "reconciliation__payer_id",
        "denialCode": "denial_code_id",
        "amount": "amount_aed",
        "settlementDate": "reconciliation__remittance__date_settlement",
    }
    SORTS = {
        "amount": "amount_aed",
        "settlementDate": "reconciliation__remittance__date_settlement",
        "payerId": "reconciliation__payer_id",
    }
    # Projected values (§5.8) with no single stored column behind them.
    STATUS_FILTER = {
        "RECOVERED": Q(status=VarianceStatus.RECOVERED),
        "WRITTEN_OFF": Q(status=VarianceStatus.WRITTEN_OFF),
        "ROUTED_TO_APPEAL": Q(status=VarianceStatus.INVESTIGATING, routed_to_appeal=True),
        "UNDER_INVESTIGATION": Q(status=VarianceStatus.INVESTIGATING, routed_to_appeal=False),
        "OPEN": Q(status=VarianceStatus.INVESTIGATING),
    }
    LINE_STATUS_FILTER = {
        "UNDERPAID": "Underpaid",
        "SHORT_PAID": "Short-paid",
        "UNMATCHED": "Unmatched",
    }

    def get(self, request):
        qs = (
            _scoped(Variance, request)
            .select_related(
                "reconciliation",
                "reconciliation__case",
                "reconciliation__remittance",
                "denial_code",
                "remit_line",
            )
        )

        wanted_status = request.query_params.get("filter[status]")
        if wanted_status:
            if wanted_status not in self.STATUS_FILTER:
                raise ApiError(ErrorCode.VALIDATION_FAILED, f"Unknown status: {wanted_status}")
            qs = qs.filter(self.STATUS_FILTER[wanted_status])

        wanted_line = request.query_params.get("filter[lineStatus]")
        if wanted_line:
            if wanted_line not in self.LINE_STATUS_FILTER:
                raise ApiError(ErrorCode.VALIDATION_FAILED, f"Unknown lineStatus: {wanted_line}")
            qs = qs.filter(remit_line__status=self.LINE_STATUS_FILTER[wanted_line])

        qs = _apply_filters(
            qs, request, self.FILTERS, skip={"filter[status]", "filter[lineStatus]"}
        )
        # "Default sort is descending by amount — the worklist exists to
        # surface the largest recoverable exposure first" (§5.8).
        qs = _apply_sort(qs, request, self.SORTS, default="-amount")
        return paginate(self, qs, VarianceSerializer, request)


class VarianceResolveView(SpecApiView, APIView):
    """POST /api/variances/{varianceId}/resolve — WP-84/85/86."""

    required_scopes = {"POST": WRITE}

    def post(self, request, variance_id=None):
        actor = require_actor(request)
        # §3.6: state-changing POSTs accept a key; unlike posting a payment
        # this one is already guarded against repeats by the state check below,
        # so the header is honoured but not demanded.
        return idempotent_call(
            request,
            tenant_id=_tenant_id(request),
            operation=lambda: self._resolve(request, variance_id, actor),
            required=False,
        )

    def _resolve(self, request, variance_id, actor):
        variance = (
            _scoped(Variance, request)
            .select_related("reconciliation", "reconciliation__case", "reconciliation__remittance")
            .filter(pk=variance_id)
            .first()
        )
        if variance is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No variance {variance_id}.")

        check_if_match(request, variance, required=True)

        body = ResolveVarianceRequestSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        action = body.validated_data["action"]
        reason = body.validated_data.get("reason") or ""

        if variance.status != VarianceStatus.INVESTIGATING:
            raise ApiError(
                ErrorCode.INVALID_STATE_TRANSITION,
                f"This variance is already {variance.status}.",
            )

        remittance = variance.reconciliation.remittance
        if action == "WRITE_OFF":
            resolve_variance(remittance, outcome="written_off", reviewer=actor)
        elif action == "ROUTE_TO_APPEAL":
            if variance.routed_to_appeal:
                raise ApiError(
                    ErrorCode.INVALID_STATE_TRANSITION,
                    "This variance has already been routed to appeal.",
                )
            route_to_appeal(variance, reviewer=actor)
        else:  # OPEN_INVESTIGATION
            assignee_id = body.validated_data.get("assignee_id")
            variance.owner_id = assignee_id or variance.owner_id
            variance.reason = reason or variance.reason
            variance.save(update_fields=["owner", "reason", "updated_at"])
            recon = variance.reconciliation
            recon.investigation_status = InvestigationStatus.OPEN
            recon.save(update_fields=["investigation_status", "updated_at"])

        variance.refresh_from_db()
        return self.etag_response(VarianceSerializer(variance).data, variance)

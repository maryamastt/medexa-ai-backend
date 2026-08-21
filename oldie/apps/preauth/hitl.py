"""
PA-5 — Human-in-the-loop (WP-68/69).

Agentic: HITL is a first-class wait state. Approval ≠ transmit.
CS: FSM transitions only; illegal states raise IllegalTransition.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from django.db import transaction
from django.utils import timezone

from apps.common.enums import ReviewStatus, SubmissionStatus
from apps.encounters.models import ServiceOrder
from apps.preauth.fsm import IllegalTransition, assert_hitl_may_accept
from apps.preauth.learning import record_hitl_outcome
from apps.preauth.models import AuthorizationRequest
from apps.preauth.events import emit


@dataclass(frozen=True, slots=True)
class HitlCommand:
    tenant_id: UUID
    order_id: UUID
    actor: str
    correlation_id: str
    action: str  # accept | override | escalate
    note: str = ""
    override_recommendation: str | None = None


@dataclass(frozen=True, slots=True)
class HitlResult:
    authorization_request_id: UUID
    review_status: str
    submission_status: str
    action: str
    agent_recommendation: str | None
    divergence_recorded: bool


def _current_auth(*, tenant_id: UUID, order_id: UUID) -> tuple[ServiceOrder, AuthorizationRequest]:
    order = ServiceOrder.objects.filter(tenant_id=tenant_id, id=order_id).first()
    if order is None:
        raise LookupError("ServiceOrder not found")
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
        raise LookupError("No AuthorizationRequest — assess first")
    return order, auth


def _agent_recommendation_from_auth(auth: AuthorizationRequest) -> str | None:
    for item in auth.top_factors or []:
        if isinstance(item, dict) and item.get("_recommendation"):
            return str(item["_recommendation"])
        if isinstance(item, str) and item.startswith("recommendation:"):
            return item.split(":", 1)[1].strip()
    return None


def apply_hitl(command: HitlCommand) -> HitlResult:
    action = command.action.strip().lower()
    if action not in {"accept", "override", "escalate"}:
        raise ValueError("action must be accept|override|escalate")

    with transaction.atomic():
        order, auth = _current_auth(
            tenant_id=command.tenant_id, order_id=command.order_id
        )
        agent_rec = _agent_recommendation_from_auth(auth)

        if action == "accept":
            assert_hitl_may_accept(review_status=auth.review_status)
            auth.review_status = ReviewStatus.ACCEPTED
            if auth.submission_status == SubmissionStatus.NOT_READY:
                # Human accepted — packet may still need docs; mark Ready when no missing
                if not (auth.missing_documents or []):
                    auth.submission_status = SubmissionStatus.READY
            divergence = False
        elif action == "override":
            if auth.review_status not in {
                ReviewStatus.PENDING,
                ReviewStatus.ESCALATED,
            }:
                raise IllegalTransition(
                    f"Cannot override from review_status={auth.review_status!r}"
                )
            auth.review_status = ReviewStatus.CHANGED
            if command.override_recommendation:
                factors = list(auth.top_factors or [])
                factors.append(
                    {
                        "_recommendation": command.override_recommendation,
                        "_overridden_by": command.actor,
                        "_note": command.note,
                    }
                )
                auth.top_factors = factors
            if not (auth.missing_documents or []):
                auth.submission_status = SubmissionStatus.READY
            divergence = True
        else:  # escalate
            if auth.review_status not in {
                ReviewStatus.PENDING,
                ReviewStatus.CHANGED,
            }:
                raise IllegalTransition(
                    f"Cannot escalate from review_status={auth.review_status!r}"
                )
            auth.review_status = ReviewStatus.ESCALATED
            auth.submission_status = SubmissionStatus.NOT_READY
            divergence = False

        auth.updated_by = command.actor
        auth.save(
            update_fields=[
                "review_status",
                "submission_status",
                "top_factors",
                "updated_by",
                "updated_at",
            ]
        )

        diverged = record_hitl_outcome(
            tenant_id=command.tenant_id,
            order=order,
            auth=auth,
            actor=command.actor,
            action=action,
            agent_recommendation=agent_rec,
            human_action=action,
            note=command.note,
            correlation_id=command.correlation_id,
            force_divergence=divergence,
        )

    emit(
        "preauth.pending_review"
        if action == "escalate"
        else "preauth.reviewed",
        tenant_id=command.tenant_id,
        correlation_id=command.correlation_id,
        payload={
            "orderId": str(command.order_id),
            "authorizationRequestId": str(auth.id),
            "action": action,
            "reviewStatus": auth.review_status,
        },
    )

    return HitlResult(
        authorization_request_id=auth.id,
        review_status=auth.review_status,
        submission_status=auth.submission_status,
        action=action,
        agent_recommendation=agent_rec,
        divergence_recorded=diverged,
    )

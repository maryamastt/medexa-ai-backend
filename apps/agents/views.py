from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import (
    Agent,
    AgentDecision,
    AgentRun,
    Divergence,
    HumanReview,
)
from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimStatusHistory
from apps.common.nesting import NestedViewMixin, get_profile, require_parent


class AgentSerializer(serializers.ModelSerializer):
    class Meta:
        model = Agent
        fields = ("id", "agent_type", "name", "version", "is_active")


class AgentRunSerializer(serializers.ModelSerializer):
    class Meta:
        model = AgentRun
        fields = (
            "id",
            "claim",
            "agent",
            "mode",
            "status",
            "started_at",
            "completed_at",
            "error_message",
            "created_at",
        )


class AgentDecisionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AgentDecision
        fields = (
            "id",
            "agent_run",
            "decision",
            "confidence_score",
            "reasoning_text",
            "missing_info",
            "recommended_action",
            "risk_flags",
            "approval_likelihood",
            "cited_rules",
            "cited_chunks",
            "created_at",
        )


class HumanReviewSerializer(serializers.ModelSerializer):
    class Meta:
        model = HumanReview
        fields = (
            "id",
            "claim",
            "agent_decision",
            "reviewer",
            "decision",
            "override_reason",
            "correction_category",
            "comments",
            "time_spent_seconds",
            "reviewed_at",
            "payer_outcome",
            "payer_denial_code",
        )
        read_only_fields = ("reviewer", "reviewed_at", "claim")


class DivergenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Divergence
        fields = (
            "id",
            "claim",
            "agent_decision",
            "human_review",
            "resolution",
            "status",
            "learned_rule_candidate",
            "learned_rule",
            "resolved_by",
            "resolved_at",
            "created_at",
        )
        read_only_fields = ("claim", "resolved_by", "resolved_at")


@extend_schema_view(
    list=extend_schema(tags=["agent"], summary="List agents"),
    retrieve=extend_schema(tags=["agent"], summary="Get agent"),
)
class AgentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Agent.objects.all()
    serializer_class = AgentSerializer


@extend_schema_view(
    list=extend_schema(tags=["agent"], summary="List agent runs for claim"),
    retrieve=extend_schema(tags=["agent"], summary="Get agent run"),
)
class AgentRunViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = AgentRun.objects.select_related("claim", "agent")
    serializer_class = AgentRunSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("agent", "status", "mode")


@extend_schema_view(
    list=extend_schema(tags=["agent"], summary="List agent decisions for claim"),
    retrieve=extend_schema(tags=["agent"], summary="Get agent decision"),
)
class AgentDecisionViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = AgentDecision.objects.select_related("agent_run")
    serializer_class = AgentDecisionSerializer
    parent_lookups = {"claim_id": "agent_run__claim_id"}
    filterset_fields = ("agent_run", "decision")


@extend_schema_view(
    list=extend_schema(tags=["agent"], summary="List human reviews for claim"),
    retrieve=extend_schema(tags=["agent"], summary="Get human review"),
    create=extend_schema(tags=["agent"], summary="Submit human review"),
)
class HumanReviewViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = HumanReview.objects.select_related(
        "claim", "agent_decision", "reviewer"
    )
    serializer_class = HumanReviewSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("decision", "reviewer")
    http_method_names = ["get", "post", "head", "options"]

    def perform_create(self, serializer):
        claim = require_parent(Claim, self.kwargs["claim_id"])
        profile = get_profile(self.request)
        review = serializer.save(reviewer=profile, claim=claim)
        agent_decision = review.agent_decision
        agent_value = agent_decision.decision
        human_accepted = review.decision == HumanReview.Decision.ACCEPT

        disagrees = review.decision in {
            HumanReview.Decision.OVERRIDE,
            HumanReview.Decision.REJECT,
        }
        if disagrees:
            Divergence.objects.create(
                claim=review.claim,
                agent_decision=agent_decision,
                human_review=review,
                status=Divergence.Status.OPEN,
            )

        old = claim.status
        if review.decision == HumanReview.Decision.ACCEPT:
            claim.status = Claim.Status.APPROVED
        elif review.decision == HumanReview.Decision.ESCALATE:
            claim.status = Claim.Status.ESCALATED
        elif review.decision == HumanReview.Decision.OVERRIDE:
            claim.status = Claim.Status.UNDER_REVIEW
        elif review.decision == HumanReview.Decision.REJECT:
            claim.status = Claim.Status.REJECTED
        claim.save(update_fields=["status", "updated_at"])
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason=review.override_reason or review.comments,
            source="human",
        )
        log_event(
            action="human_review.created",
            entity_type="HumanReview",
            entity_id=str(review.id),
            organization=claim.organization,
            actor=profile,
            claim_id=claim.claim_number,
            payload={
                "decision": review.decision,
                "agent_decision": agent_value,
                "accepted": human_accepted,
            },
        )


@extend_schema_view(
    list=extend_schema(tags=["agent"], summary="List divergences for claim"),
    retrieve=extend_schema(tags=["agent"], summary="Get divergence"),
    partial_update=extend_schema(tags=["agent"], summary="Update divergence"),
)
class DivergenceViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = Divergence.objects.select_related(
        "claim", "agent_decision", "human_review", "learned_rule"
    )
    serializer_class = DivergenceSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("status", "resolution")
    http_method_names = ["get", "patch", "post", "head", "options"]

    @extend_schema(
        tags=["agent"],
        summary="Resolve divergence; optionally create learned rule",
        request={
            "application/json": {
                "type": "object",
                "properties": {
                    "resolution": {"type": "string"},
                    "create_learned_rule": {"type": "boolean"},
                    "learned_rule_candidate": {"type": "object"},
                },
                "required": ["resolution"],
            }
        },
        responses={200: DivergenceSerializer},
    )
    @action(detail=True, methods=["post"])
    def resolve(self, request, claim_id=None, pk=None):
        divergence = self.get_object()
        resolution = request.data.get("resolution")
        if resolution not in Divergence.Resolution.values:
            return Response(
                {"detail": "Invalid resolution."}, status=status.HTTP_400_BAD_REQUEST
            )
        profile = get_profile(request)
        divergence.resolution = resolution
        divergence.status = Divergence.Status.RESOLVED
        divergence.resolved_by = profile
        divergence.resolved_at = timezone.now()

        learned = None
        if (
            resolution == Divergence.Resolution.HUMAN_CORRECT
            and request.data.get("create_learned_rule")
        ):
            from apps.rules.models import Rule

            from apps.rules.services import normalize_workflow_step

            candidate = request.data.get("learned_rule_candidate") or {}
            step = normalize_workflow_step(
                candidate.get("workflow_step") or divergence.workflow_step
            )
            action = candidate.get("action", Rule.Action.FLAG)
            if action not in Rule.Action.values:
                action = Rule.Action.FLAG
            severity = candidate.get("severity", Rule.Severity.MEDIUM)
            if severity not in Rule.Severity.values:
                severity = Rule.Severity.MEDIUM
            rule = Rule.objects.create(
                organization=divergence.claim.organization,
                rule_code=candidate.get(
                    "rule_code", f"LRN-{divergence.id}-{int(timezone.now().timestamp())}"
                ),
                name=candidate.get("name", f"Learned from divergence {divergence.id}"),
                rule_type=Rule.RuleType.MEDEXA,
                workflow_step=step,
                payer=divergence.claim.payer,
                code_system=candidate.get("code_system", ""),
                code=candidate.get("code"),
                condition_json=candidate.get("condition_json", {}),
                action=action,
                severity=severity,
                source=Rule.Source.DIVERGENCE,
                is_active=False,
                created_by=profile,
            )
            divergence.learned_rule = rule
            divergence.learned_rule_candidate = candidate
            divergence.status = Divergence.Status.LEARNED_RULE_CREATED
            learned = rule.pk

        divergence.save()
        log_event(
            action="divergence.resolved",
            entity_type="Divergence",
            entity_id=str(divergence.id),
            organization=divergence.claim.organization,
            actor=profile,
            claim_id=divergence.claim.claim_number,
            payload={"resolution": resolution, "learned_rule_id": learned},
        )
        return Response(DivergenceSerializer(divergence).data)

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
    cited_rules = serializers.SerializerMethodField()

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

    def get_cited_rules(self, obj):
        from apps.rules.citations import rule_ids_for_run

        return rule_ids_for_run(obj.agent_run)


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
            "workflow_step",
            "scenario_key",
            "resolution",
            "status",
            "learned_rule_candidate",
            "learned_rule",
            "resolved_by",
            "resolved_at",
            "created_at",
        )
        read_only_fields = (
            "claim",
            "scenario_key",
            "resolved_by",
            "resolved_at",
        )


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
    queryset = AgentDecision.objects.select_related("agent_run").prefetch_related(
        "agent_run__rule_citations"
    )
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
            from apps.rules.services import WORKFLOW_BY_AGENT

            step = ""
            agent = getattr(agent_decision.agent_run, "agent", None)
            if agent:
                step = WORKFLOW_BY_AGENT.get(agent.agent_type, "") or ""
            Divergence.objects.create(
                claim=review.claim,
                agent_decision=agent_decision,
                human_review=review,
                workflow_step=step,
                status=Divergence.Status.OPEN,
            )

        old = claim.status
        agent = getattr(getattr(agent_decision, "agent_run", None), "agent", None)
        agent_type = getattr(agent, "agent_type", "") if agent else ""

        if review.decision == HumanReview.Decision.ACCEPT:
            if agent_type == Agent.AgentType.PREAUTH:
                claim.status = Claim.Status.PREAUTH_DONE
            else:
                claim.status = Claim.Status.APPROVED
        elif review.decision == HumanReview.Decision.ESCALATE:
            claim.status = Claim.Status.ESCALATED
        elif review.decision == HumanReview.Decision.OVERRIDE:
            claim.status = Claim.Status.UNDER_REVIEW
        elif review.decision == HumanReview.Decision.REJECT:
            claim.status = Claim.Status.REJECTED
        claim.save(update_fields=["status", "updated_at"])

        from apps.preauth.services import close_open_inbox_items

        if agent_type == Agent.AgentType.PREAUTH:
            close_open_inbox_items(claim, item_type="preauth_review")
        elif agent_type == Agent.AgentType.ELIGIBILITY:
            close_open_inbox_items(claim, item_type="eligibility_review")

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
        summary="Resolve divergence; count toward learned-rule threshold",
        description=(
            "On resolution=human_correct, counts same-scenario divergences. "
            "At threshold (3) creates a pending MEDEXA learned rule "
            "(source=divergence). Pass create_learned_rule=true to force-create "
            "before threshold. Then use /api/rule/{id}/activate|decline|modify/."
        ),
        request={
            "application/json": {
                "type": "object",
                "properties": {
                    "resolution": {"type": "string"},
                    "create_learned_rule": {
                        "type": "boolean",
                        "description": "Force create pending learned rule before threshold",
                    },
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
        divergence.save(
            update_fields=[
                "resolution",
                "status",
                "resolved_by",
                "resolved_at",
                "updated_at",
            ]
        )

        learn_meta = None
        if resolution == Divergence.Resolution.HUMAN_CORRECT:
            from apps.rules.learned import process_human_correct_divergence

            candidate = request.data.get("learned_rule_candidate") or {}
            if request.data.get("learned_rule_candidate") is not None:
                divergence.learned_rule_candidate = candidate
                divergence.save(
                    update_fields=["learned_rule_candidate", "updated_at"]
                )
            learn_meta = process_human_correct_divergence(
                divergence,
                profile=profile,
                candidate=candidate,
                force_create=bool(request.data.get("create_learned_rule")),
            )
            divergence.refresh_from_db()

        log_event(
            action="divergence.resolved",
            entity_type="Divergence",
            entity_id=str(divergence.id),
            organization=divergence.claim.organization,
            actor=profile,
            claim_id=divergence.claim.claim_number,
            payload={
                "resolution": resolution,
                "learned": learn_meta,
            },
        )
        data = DivergenceSerializer(divergence).data
        if learn_meta:
            data["learned_meta"] = learn_meta
        return Response(data)

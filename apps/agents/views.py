from django.utils import timezone
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import (
    Agent,
    AgentDecision,
    AgentRun,
    Divergence,
    HumanReview,
    TrustGraduation,
)
from apps.audit.models import AuditEvent
from apps.claims.models import Claim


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
        read_only_fields = ("reviewer", "reviewed_at")
        extra_kwargs = {"claim": {"required": False}}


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


class TrustGraduationSerializer(serializers.ModelSerializer):
    class Meta:
        model = TrustGraduation
        fields = (
            "id",
            "agent",
            "payer",
            "mode",
            "accuracy_rate",
            "case_count",
            "graduated_at",
            "revoked_at",
        )


class AgentViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Agent.objects.all()
    serializer_class = AgentSerializer


class AgentRunViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AgentRun.objects.select_related("claim", "agent")
    serializer_class = AgentRunSerializer
    filterset_fields = ("claim", "agent", "status", "mode")


class AgentDecisionViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AgentDecision.objects.select_related("agent_run")
    serializer_class = AgentDecisionSerializer
    filterset_fields = ("agent_run", "decision")


class HumanReviewViewSet(viewsets.ModelViewSet):
    queryset = HumanReview.objects.select_related(
        "claim", "agent_decision", "reviewer"
    )
    serializer_class = HumanReviewSerializer
    filterset_fields = ("claim", "decision", "reviewer")
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        claim_id = self.kwargs.get("claim_id")
        if claim_id is not None:
            qs = qs.filter(claim_id=claim_id)
        return qs

    def perform_create(self, serializer):
        from django.contrib.auth import get_user_model

        from apps.claims.exceptions import InvalidClaimTransition
        from apps.claims.services.status import claim_status_service
        from apps.common.nesting import get_profile, require_parent
        from apps.preauth.services import close_open_inbox_items

        profile = get_profile(self.request) or (
            self.request.user
            if getattr(self.request.user, "is_authenticated", False)
            else None
        )
        # HumanReview.reviewer is required; Postman with AUTH_REQUIRED=False has no user.
        if profile is None:
            User = get_user_model()
            profile, _ = User.objects.get_or_create(
                email="system@medexa.local",
                defaults={"full_name": "System Reviewer", "role": User.Role.REVIEWER},
            )
        claim_id = self.kwargs.get("claim_id")
        if claim_id is not None:
            claim = require_parent(Claim, claim_id)
            review = serializer.save(reviewer=profile, claim=claim)
        else:
            review = serializer.save(reviewer=profile)
            claim = review.claim

        agent_decision = review.agent_decision
        agent_value = agent_decision.decision
        human_accepted = review.decision == HumanReview.Decision.ACCEPT

        # Map accept vs override into divergence when they disagree
        disagrees = review.decision in {
            HumanReview.Decision.OVERRIDE,
            HumanReview.Decision.REJECT,
        }
        if disagrees:
            Divergence.objects.create(
                claim=claim,
                agent_decision=agent_decision,
                human_review=review,
                status=Divergence.Status.OPEN,
            )

        agent = getattr(getattr(agent_decision, "agent_run", None), "agent", None)
        agent_type = getattr(agent, "agent_type", "") if agent else ""

        target = None
        if review.decision == HumanReview.Decision.ACCEPT:
            if agent_type == Agent.AgentType.PREAUTH:
                target = Claim.Status.PREAUTH_DONE
            elif agent_type == Agent.AgentType.ELIGIBILITY:
                # Eligible after human accept → continue RCM into pre-auth, not submission.
                target = Claim.Status.READY_FOR_PREAUTH
            else:
                target = Claim.Status.APPROVED
        elif review.decision == HumanReview.Decision.ESCALATE:
            target = Claim.Status.ESCALATED
        elif review.decision == HumanReview.Decision.OVERRIDE:
            target = Claim.Status.OVERRIDDEN
        elif review.decision == HumanReview.Decision.REJECT:
            target = Claim.Status.ESCALATED

        transition_error = ""
        if target and claim.status != target:
            reason = review.override_reason or review.comments or f"Human review {review.decision}"
            try:
                # Route via pending_human_review when needed so FSM stays legal.
                if target not in claim_status_service.allowed_targets(claim.status):
                    if Claim.Status.PENDING_HUMAN_REVIEW in claim_status_service.allowed_targets(
                        claim.status
                    ):
                        claim_status_service.transition(
                            claim,
                            to_status=Claim.Status.PENDING_HUMAN_REVIEW,
                            actor=profile,
                            reason="Routed to human review",
                            source="human",
                        )
                        claim.refresh_from_db()
                    elif Claim.Status.UNDER_REVIEW in claim_status_service.allowed_targets(
                        claim.status
                    ):
                        claim_status_service.transition(
                            claim,
                            to_status=Claim.Status.UNDER_REVIEW,
                            actor=profile,
                            reason="Routed under review",
                            source="human",
                        )
                        claim.refresh_from_db()
                if claim.status != target:
                    claim_status_service.transition(
                        claim,
                        to_status=target,
                        actor=profile,
                        reason=reason,
                        source="human",
                    )
            except InvalidClaimTransition as exc:
                transition_error = str(exc)

        if agent_type == Agent.AgentType.PREAUTH:
            close_open_inbox_items(claim, item_type="preauth_review")
        elif agent_type == Agent.AgentType.ELIGIBILITY:
            close_open_inbox_items(claim, item_type="eligibility_review")

        AuditEvent.objects.create(
            organization=claim.organization,
            actor=profile,
            action="human_review.created",
            entity_type="HumanReview",
            entity_id=str(review.id),
            claim_id=claim.claim_number,
            payload={
                "decision": review.decision,
                "agent_decision": agent_value,
                "accepted": human_accepted,
                "target_status": target,
                "transition_error": transition_error or None,
            },
        )


class DivergenceViewSet(viewsets.ModelViewSet):
    queryset = Divergence.objects.select_related(
        "claim", "agent_decision", "human_review", "learned_rule"
    )
    serializer_class = DivergenceSerializer
    filterset_fields = ("claim", "status", "resolution")
    http_method_names = ["get", "patch", "post", "head", "options"]

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        """Resolve divergence; optionally create draft learned rule."""
        divergence = self.get_object()
        resolution = request.data.get("resolution")
        if resolution not in Divergence.Resolution.values:
            return Response(
                {"detail": "Invalid resolution."}, status=status.HTTP_400_BAD_REQUEST
            )
        profile = (
            request.user if getattr(request.user, "is_authenticated", False) else None
        )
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

            candidate = request.data.get("learned_rule_candidate") or {}
            rule = Rule.objects.create(
                organization=divergence.claim.organization,
                rule_code=candidate.get(
                    "rule_code", f"LRN-{divergence.id}-{int(timezone.now().timestamp())}"
                ),
                name=candidate.get("name", f"Learned from divergence {divergence.id}"),
                rule_type=Rule.RuleType.LEARNED,
                payer=divergence.claim.payer,
                condition_json=candidate.get("condition_json", {}),
                action=candidate.get("action", "needs_review"),
                severity=candidate.get("severity", Rule.Severity.WARNING),
                source=Rule.Source.LEARNED,
                status=Rule.Status.DRAFT,
                created_by=profile,
            )
            divergence.learned_rule = rule
            divergence.learned_rule_candidate = candidate
            divergence.status = Divergence.Status.LEARNED_RULE_CREATED
            learned = rule.id

        divergence.save()
        AuditEvent.objects.create(
            organization=divergence.claim.organization,
            actor=profile,
            action="divergence.resolved",
            entity_type="Divergence",
            entity_id=str(divergence.id),
            claim_id=divergence.claim.claim_number,
            payload={"resolution": resolution, "learned_rule_id": learned},
        )
        return Response(DivergenceSerializer(divergence).data)


class TrustGraduationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = TrustGraduation.objects.select_related("agent", "payer")
    serializer_class = TrustGraduationSerializer
    filterset_fields = ("agent", "payer", "mode")

from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.agents.models import Agent, AgentDecision, AgentRun
from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimStatusHistory
from apps.common.nesting import NestedViewMixin, get_profile, require_parent
from apps.eligibility.models import EligibilityCheck


class EligibilityCheckSerializer(serializers.ModelSerializer):
    class Meta:
        model = EligibilityCheck
        fields = (
            "id",
            "claim",
            "coverage",
            "agent_run",
            "result",
            "confidence_score",
            "missing_information",
            "cited_rule_ids",
            "explanation",
            "checked_at",
        )
        read_only_fields = ("claim",)


@extend_schema_view(
    list=extend_schema(tags=["eligibility"], summary="List eligibility checks for claim"),
    retrieve=extend_schema(tags=["eligibility"], summary="Get eligibility check"),
)
class EligibilityCheckViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = EligibilityCheck.objects.select_related("claim", "coverage", "agent_run")
    serializer_class = EligibilityCheckSerializer
    parent_lookups = {"claim_id": "claim_id"}
    filterset_fields = ("result",)

    @extend_schema(
        tags=["eligibility"],
        summary="Run eligibility agent (stub)",
        request=None,
        responses={201: EligibilityCheckSerializer},
    )
    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.ELIGIBILITY,
            defaults={"name": "Eligibility Agent", "version": "1.0.0"},
        )
        profile = get_profile(request)
        now = timezone.now()
        run = AgentRun.objects.create(
            claim=claim,
            agent=agent,
            mode=AgentRun.Mode.SHADOW,
            status=AgentRun.Status.RUNNING,
            started_at=now,
        )

        coverage = claim.coverage
        missing = []
        if coverage is None:
            result = EligibilityCheck.Result.NEEDS_REVIEW
            missing.append("coverage")
            confidence = 0.4
            explanation = "No coverage linked to claim."
        elif coverage.status != coverage.Status.ACTIVE:
            result = EligibilityCheck.Result.NOT_ELIGIBLE
            confidence = 0.95
            explanation = f"Coverage status is {coverage.status}."
        else:
            result = EligibilityCheck.Result.ELIGIBLE
            confidence = 0.9
            explanation = "Coverage active; deterministic eligibility passed."

        from apps.rules.models import Rule
        from apps.rules.services import rules_for_step

        rules = list(
            rules_for_step(Rule.WorkflowStep.ELIGIBILITY, payer=claim.payer)
        )
        fired = [r.pk for r in rules]
        if any(r.action == Rule.Action.BLOCK for r in rules):
            result = EligibilityCheck.Result.NEEDS_REVIEW
            confidence = min(confidence, 0.55)
            explanation = f"{explanation} BLOCK eligibility rule(s) cited."

        decision_map = {
            EligibilityCheck.Result.ELIGIBLE: AgentDecision.Decision.ELIGIBLE,
            EligibilityCheck.Result.NOT_ELIGIBLE: AgentDecision.Decision.NOT_ELIGIBLE,
            EligibilityCheck.Result.NEEDS_REVIEW: AgentDecision.Decision.NEEDS_REVIEW,
        }
        decision = AgentDecision.objects.create(
            agent_run=run,
            decision=decision_map[result],
            confidence_score=confidence,
            reasoning_text=explanation,
            missing_info=missing,
            recommended_action=(
                "Proceed to pre-auth"
                if result == EligibilityCheck.Result.ELIGIBLE
                else "Human review"
            ),
        )
        if fired:
            decision.cited_rules.set(fired)

        run.status = AgentRun.Status.COMPLETED
        run.completed_at = timezone.now()
        run.save(update_fields=["status", "completed_at"])

        check = EligibilityCheck.objects.create(
            claim=claim,
            coverage=coverage,
            agent_run=run,
            result=result,
            confidence_score=confidence,
            missing_information=missing,
            cited_rule_ids=fired,
            explanation=explanation,
        )

        old = claim.status
        claim.status = Claim.Status.ELIGIBILITY_DONE
        claim.save(update_fields=["status", "updated_at"])
        ClaimStatusHistory.objects.create(
            claim=claim,
            from_status=old,
            to_status=claim.status,
            changed_by=profile,
            reason="Eligibility agent completed",
            source="agent",
        )
        log_event(
            action="eligibility.run",
            entity_type="EligibilityCheck",
            entity_id=str(check.id),
            organization=claim.organization,
            actor=profile,
            actor_type="agent",
            claim_id=claim.claim_number,
            payload={"result": result, "confidence": confidence},
        )
        return Response(
            EligibilityCheckSerializer(check).data, status=status.HTTP_201_CREATED
        )

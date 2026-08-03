from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.claims.models import Claim
from apps.claims.services.eligibility_kickoff import kickoff_eligibility_agent
from apps.eligibility.models import EligibilityCheck
from rest_framework import serializers


class EligibilityCheckSerializer(serializers.ModelSerializer):
    cited_rule_ids = serializers.SerializerMethodField()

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
            "dhpo_reference",
            "checked_at",
        )

    def get_cited_rule_ids(self, obj) -> list[int]:
        from apps.rules.citations import rule_ids_for_run

        return rule_ids_for_run(obj.agent_run)


class EligibilityCheckViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = EligibilityCheck.objects.select_related("claim", "coverage", "agent_run")
    serializer_class = EligibilityCheckSerializer
    filterset_fields = ("claim", "result")

    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        """Re-run eligibility via shared kickoff service (status FSM aware)."""
        claim_id = claim_id or request.data.get("claim")
        try:
            claim = Claim.objects.select_related("coverage", "payer").get(pk=claim_id)
        except Claim.DoesNotExist:
            return Response({"detail": "Claim not found."}, status=404)

        actor = (
            request.user if getattr(request.user, "is_authenticated", False) else None
        )
        # Allow re-kick only from ready_for_eligibility or eligibility_failed
        if claim.status == Claim.Status.ELIGIBILITY_FAILED:
            from apps.claims.services.status import claim_status_service

            claim_status_service.transition(
                claim,
                to_status=Claim.Status.READY_FOR_ELIGIBILITY,
                actor=actor,
                reason="Eligibility re-run requested",
                source="api",
            )
            claim.refresh_from_db()

        check = kickoff_eligibility_agent(claim, actor=actor)
        return Response(
            EligibilityCheckSerializer(check).data, status=status.HTTP_201_CREATED
        )

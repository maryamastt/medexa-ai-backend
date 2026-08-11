"""Eligibility API — new EligibilityCheck fields (case FK, no agent_run)."""

from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.claims.models import Claim
from apps.claims.services.eligibility_kickoff import kickoff_eligibility_agent
from apps.common.nesting import NestedViewMixin, get_profile, require_parent
from apps.eligibility.models import EligibilityCheck


class EligibilityCheckSerializer(serializers.ModelSerializer):
    claim = serializers.UUIDField(source="case_id", read_only=True)
    cited_rule_ids = serializers.SerializerMethodField()

    class Meta:
        model = EligibilityCheck
        fields = (
            "id",
            "tenant",
            "case",
            "claim",
            "status",
            "verification_method",
            "network_status",
            "effective_from",
            "effective_to",
            "deductible_aed",
            "deductible_remaining_aed",
            "referral_required",
            "auth_required",
            "uncertain_fields",
            "fhir_coverageeligibilityresponse_id",
            "requested_at",
            "completed_at",
            "cited_rule_ids",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("case", "tenant")

    def get_cited_rule_ids(self, obj) -> list:
        return []


class EligibilityCheckViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = EligibilityCheck.objects.select_related("case")
    serializer_class = EligibilityCheckSerializer
    parent_lookups = {"claim_id": "case_id"}
    filterset_fields = ("status",)

    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        if claim_id is not None:
            claim = require_parent(Claim, claim_id)
        else:
            claim_pk = request.data.get("claim") or request.data.get("case")
            try:
                claim = Claim.objects.get(pk=claim_pk)
            except Claim.DoesNotExist:
                return Response({"detail": "Claim not found."}, status=404)

        actor = get_profile(request) or (
            request.user if getattr(request.user, "is_authenticated", False) else None
        )
        check = kickoff_eligibility_agent(claim, actor=actor)
        return Response(
            EligibilityCheckSerializer(check).data, status=status.HTTP_201_CREATED
        )

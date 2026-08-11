"""Preauth API — AuthorizationRequest (PreAuthRequest alias); no AgentRun."""

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.common.nesting import NestedViewMixin, require_parent
from apps.claims.models import Claim
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy


class PreAuthRequestSerializer(serializers.ModelSerializer):
    claim = serializers.UUIDField(source="case_id", read_only=True)
    cited_rule_ids = serializers.SerializerMethodField()

    class Meta:
        model = PreAuthRequest
        fields = (
            "id",
            "tenant",
            "case",
            "claim",
            "requirement",
            "review_status",
            "submission_status",
            "payer_decision",
            "expires_at",
            "approval_likelihood",
            "top_factors",
            "missing_documents",
            "cited_rule",
            "cited_rule_ids",
            "fhir_claimresponse_id",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("case", "tenant")

    def get_cited_rule_ids(self, obj):
        return []


class PriorAuthPolicySerializer(serializers.ModelSerializer):
    class Meta:
        model = PriorAuthPolicy
        fields = (
            "id",
            "payer",
            "service_code",
            "service_label",
            "requirement",
            "condition",
            "required_docs",
            "policy_ref",
            "created_at",
            "updated_at",
        )


@extend_schema_view(
    list=extend_schema(tags=["preauth"], summary="List preauth requests for claim"),
    retrieve=extend_schema(tags=["preauth"], summary="Get preauth request"),
)
class PreAuthRequestViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = PreAuthRequest.objects.select_related("case")
    serializer_class = PreAuthRequestSerializer
    parent_lookups = {"claim_id": "case_id"}

    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        return Response(
            {"detail": "Preauth agent run removed with AgentRun; use AuthorizationRequest directly."},
            status=status.HTTP_410_GONE,
        )

    @action(detail=False, methods=["post"], url_path="submit")
    def submit(self, request, claim_id=None):
        return Response(
            {"detail": "Preauth submit not rewired to new AuthorizationRequest yet."},
            status=status.HTTP_410_GONE,
        )

    @action(detail=True, methods=["post", "patch"], url_path="auth-status")
    def auth_status(self, request, claim_id=None, pk=None):
        return Response(
            {"detail": "Auth status update not rewired yet."},
            status=status.HTTP_410_GONE,
        )

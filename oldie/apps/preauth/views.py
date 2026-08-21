"""Preauth API — AuthorizationRequest (PreAuthRequest alias); no AgentRun."""

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.common.nesting import NestedViewMixin, require_parent
from apps.claims.models import Claim
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy


class PreAuthRequestSerializer(serializers.ModelSerializer):
    # Case no longer exists on this row (WP-173: pre-auth is scoped to the
    # service_order, which may exist before a case does). Derived read-only
    # for API back-compat with clients still expecting a "claim"/case id.
    claim = serializers.SerializerMethodField()
    cited_rule_ids = serializers.SerializerMethodField()

    class Meta:
        model = PreAuthRequest
        fields = (
            "id",
            "tenant",
            "service_order",
            "claim",
            "requirement",
            "review_status",
            "submission_status",
            "payer_decision",
            "expires_at",
            "approval_likelihood",
            "top_factors",
            "missing_documents",
            "cited_rule_ids",
            "fhir_claimresponse_id",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("service_order", "tenant")

    def get_claim(self, obj):
        note = obj.service_order.note
        case = note.finalized_cases.first() if note else None
        return case.id if case else None

    def get_cited_rule_ids(self, obj):
        return list(obj.rule_layer_results.values_list("rule_id", flat=True))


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
    queryset = PreAuthRequest.objects.select_related("service_order")
    serializer_class = PreAuthRequestSerializer
    # Routes are still mounted under /claim/<id>/ and /case/<id>/ (legacy,
    # case-scoped URLs — see config/api_urls.py). Since authorization_request
    # is no longer case-scoped, the case id is matched by walking
    # service_order -> note -> finalized_cases (the reverse of
    # Case.consultation_note). TODO: add the order-scoped route from the API
    # spec (/v1/orders/{orderId}/authorization) and retire this shim.
    parent_lookups = {"claim_id": "service_order__note__finalized_cases__id"}

    @action(detail=False, methods=["post"], url_path="run")
    def run_check(self, request, claim_id=None):
        return Response(
            {
                "detail": (
                    "Use POST /orders/{orderId}/authorization/assess/ "
                    "(API Spec §5.6 / WP-173). Claim-scoped run is retired."
                )
            },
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

"""Rules API — RuleCitation removed; Rule fields match new schema."""

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.nesting import NestedViewMixin
from apps.rules.models import Rule
from apps.rules.services import publish_or_replace_rule, retire_rule


class RuleSerializer(serializers.ModelSerializer):
    rule_code = serializers.CharField(source="code", required=False)
    organization = serializers.UUIDField(source="tenant_id", required=False, allow_null=True)

    class Meta:
        model = Rule
        fields = (
            "id",
            "tenant",
            "organization",
            "code",
            "rule_code",
            "source",
            "payer",
            "workflow_step",
            "scope",
            "condition",
            "handling",
            "provenance",
            "status",
            "added_from",
            "effective_from",
            "effective_to",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "created_at", "updated_at")


@extend_schema_view(
    list=extend_schema(tags=["rule"], summary="List rules"),
    retrieve=extend_schema(tags=["rule"], summary="Get rule"),
    create=extend_schema(tags=["rule"], summary="Create rule"),
    update=extend_schema(tags=["rule"], summary="Replace rule"),
    partial_update=extend_schema(tags=["rule"], summary="Update rule"),
    destroy=extend_schema(tags=["rule"], summary="Delete rule"),
)
class RuleViewSet(viewsets.ModelViewSet):
    queryset = Rule.objects.all()
    serializer_class = RuleSerializer
    filterset_fields = ("workflow_step", "payer", "status", "source", "tenant", "code")
    search_fields = ("code", "scope", "condition")

    @action(detail=False, methods=["post"], url_path="publish")
    def publish(self, request):
        ser = self.get_serializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = dict(ser.validated_data)
        code = data.pop("code", None) or request.data.get("rule_code") or request.data.get("code")
        if not code:
            return Response({"detail": "code required"}, status=status.HTTP_400_BAD_REQUEST)
        rule = publish_or_replace_rule(rule_code=code, **data)
        return Response(self.get_serializer(rule).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="retire")
    def retire(self, request, pk=None):
        rule = self.get_object()
        retire_rule(rule)
        return Response(self.get_serializer(rule).data)

    @action(detail=True, methods=["post"], url_path="activate")
    def activate(self, request, pk=None):
        return Response(
            {"detail": "Learned-rule activate removed with RuleCitation/HumanReview."},
            status=status.HTTP_410_GONE,
        )

    @action(detail=True, methods=["post"], url_path="decline")
    def decline(self, request, pk=None):
        return Response(
            {"detail": "Learned-rule decline removed with RuleCitation/HumanReview."},
            status=status.HTTP_410_GONE,
        )

    @action(detail=True, methods=["post"], url_path="modify")
    def modify(self, request, pk=None):
        return Response(
            {"detail": "Learned-rule modify removed with RuleCitation/HumanReview."},
            status=status.HTTP_410_GONE,
        )


class GoneCitationView(APIView):
    def get(self, request, *args, **kwargs):
        return Response(
            {"detail": "RuleCitation was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )


class RuleCitationViewSet(viewsets.ViewSet):
    def list(self, request, *args, **kwargs):
        return Response([])

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {"detail": "RuleCitation was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )


class ClaimRuleCitationViewSet(NestedViewMixin, viewsets.ViewSet):
    parent_lookups = {"claim_id": "case_id"}

    def list(self, request, *args, **kwargs):
        return Response([])

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {"detail": "RuleCitation was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.common.nesting import NestedViewMixin
from apps.rules.models import Rule, RuleCitation
from apps.rules.services import publish_or_replace_rule, retire_rule


class RuleCitationSerializer(serializers.ModelSerializer):
    rule_code = serializers.CharField(source="rule.rule_code", read_only=True)
    rule_name = serializers.CharField(source="rule.name", read_only=True)
    rule_type = serializers.CharField(source="rule.rule_type", read_only=True)
    rule_source = serializers.CharField(source="rule.source", read_only=True)
    rule_action = serializers.CharField(source="rule.action", read_only=True)
    rule_severity = serializers.CharField(source="rule.severity", read_only=True)
    workflow_step = serializers.CharField(source="rule.workflow_step", read_only=True)
    claim_id = serializers.IntegerField(source="agent_run.claim_id", read_only=True)

    class Meta:
        model = RuleCitation
        fields = (
            "citation_id",
            "agent_run",
            "claim_id",
            "rule",
            "rule_code",
            "rule_name",
            "rule_type",
            "rule_source",
            "rule_action",
            "rule_severity",
            "workflow_step",
            "result",
            "detail",
            "title",
            "reference",
            "url",
            "excerpt",
            "created_at",
        )
        read_only_fields = fields


class RuleSerializer(serializers.ModelSerializer):
    class Meta:
        model = Rule
        fields = (
            "rule_id",
            "organization",
            "rule_code",
            "name",
            "rule_type",
            "workflow_step",
            "payer",
            "code_system",
            "code",
            "condition_json",
            "action",
            "severity",
            "source",
            "status",
            "effective_from",
            "effective_to",
            "is_active",
            "scenario_key",
            "support_count",
            "source_divergence",
            "superseded_by",
            "created_by",
            "created_at",
            "updated_at",
        )
        read_only_fields = (
            "rule_id",
            "status",
            "is_active",
            "effective_to",
            "scenario_key",
            "support_count",
            "source_divergence",
            "superseded_by",
            "created_at",
            "updated_at",
        )


@extend_schema_view(
    list=extend_schema(tags=["rule"], summary="List rules"),
    retrieve=extend_schema(tags=["rule"], summary="Get rule"),
    create=extend_schema(
        tags=["rule"],
        summary="Create rule (fails if live rule_code exists — use publish)",
    ),
    update=extend_schema(tags=["rule"], summary="Replace rule"),
    partial_update=extend_schema(tags=["rule"], summary="Update rule"),
    destroy=extend_schema(tags=["rule"], summary="Delete rule"),
)
class RuleViewSet(viewsets.ModelViewSet):
    queryset = Rule.objects.select_related("payer", "superseded_by")
    serializer_class = RuleSerializer
    filterset_fields = (
        "rule_type",
        "workflow_step",
        "payer",
        "is_active",
        "status",
        "source",
        "organization",
        "action",
        "severity",
        "rule_code",
        "scenario_key",
    )
    search_fields = ("rule_code", "name", "code")

    @extend_schema(
        tags=["rule"],
        summary="Publish or replace rule by rule_code",
        request=RuleSerializer,
        responses={201: RuleSerializer},
    )
    @action(detail=False, methods=["post"], url_path="publish")
    def publish(self, request):
        ser = self.get_serializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        rule_code = data.pop("rule_code")
        data.pop("status", None)
        data.pop("is_active", None)
        data.pop("effective_to", None)
        data.pop("superseded_by", None)
        if request.user and request.user.is_authenticated and "created_by" not in data:
            data["created_by"] = request.user
        rule = publish_or_replace_rule(rule_code=rule_code, **data)
        return Response(
            self.get_serializer(rule).data, status=status.HTTP_201_CREATED
        )

    @extend_schema(
        tags=["rule"],
        summary="Retire live rule (no replacement)",
        request=None,
        responses={200: RuleSerializer},
    )
    @action(detail=True, methods=["post"], url_path="retire")
    def retire(self, request, pk=None):
        rule = self.get_object()
        if rule.status != Rule.Status.ACTIVE or rule.effective_to is not None:
            return Response(
                {"detail": "Rule is not a live active version."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        retire_rule(rule)
        return Response(self.get_serializer(rule).data)

    @extend_schema(
        tags=["rule"],
        summary="Activate pending learned rule",
        request=None,
        responses={200: RuleSerializer},
    )
    @action(detail=True, methods=["post"], url_path="activate")
    def activate(self, request, pk=None):
        from apps.rules.learned import activate_learned_rule

        rule = self.get_object()
        try:
            activate_learned_rule(rule)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(rule).data)

    @extend_schema(
        tags=["rule"],
        summary="Decline pending/active learned rule",
        request=None,
        responses={200: RuleSerializer},
    )
    @action(detail=True, methods=["post"], url_path="decline")
    def decline(self, request, pk=None):
        from apps.rules.learned import decline_learned_rule

        rule = self.get_object()
        try:
            decline_learned_rule(rule)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(rule).data)

    @extend_schema(
        tags=["rule"],
        summary="Modify pending learned rule (optional activate)",
        request={
            "application/json": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "workflow_step": {"type": "string"},
                    "code_system": {"type": "string"},
                    "code": {"type": "string"},
                    "condition_json": {"type": "object"},
                    "action": {"type": "string"},
                    "severity": {"type": "string"},
                    "activate": {"type": "boolean"},
                },
            }
        },
        responses={200: RuleSerializer},
    )
    @action(detail=True, methods=["post"], url_path="modify")
    def modify(self, request, pk=None):
        from apps.rules.learned import modify_learned_rule

        rule = self.get_object()
        activate = bool(request.data.get("activate"))
        updates = {
            k: request.data[k]
            for k in (
                "name",
                "workflow_step",
                "payer",
                "code_system",
                "code",
                "condition_json",
                "action",
                "severity",
            )
            if k in request.data
        }
        try:
            modify_learned_rule(rule, updates, activate=activate)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        rule.refresh_from_db()
        return Response(self.get_serializer(rule).data)


@extend_schema_view(
    list=extend_schema(
        tags=["rule"],
        summary="List rule citations (agent-run PASS/FAIL for Claim Room)",
    ),
    retrieve=extend_schema(tags=["rule"], summary="Get rule citation"),
)
class RuleCitationViewSet(viewsets.ReadOnlyModelViewSet):
    """Global catalog of citations; prefer claim-scoped list for Claim Room."""

    queryset = RuleCitation.objects.select_related(
        "rule", "agent_run", "agent_run__claim", "agent_run__agent"
    )
    serializer_class = RuleCitationSerializer
    lookup_field = "citation_id"
    filterset_fields = ("agent_run", "rule", "result")
    http_method_names = ["get", "head", "options"]


@extend_schema_view(
    list=extend_schema(
        tags=["claim"],
        summary="List rule citations for claim (Claim Room)",
    ),
    retrieve=extend_schema(tags=["claim"], summary="Get rule citation for claim"),
)
class ClaimRuleCitationViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    """Claim Room: all PASS/FAIL citations for this claim's agent runs."""

    queryset = RuleCitation.objects.select_related(
        "rule", "agent_run", "agent_run__agent"
    )
    serializer_class = RuleCitationSerializer
    lookup_field = "citation_id"
    parent_lookups = {"claim_id": "agent_run__claim_id"}
    filterset_fields = ("agent_run", "rule", "result")
    http_method_names = ["get", "head", "options"]

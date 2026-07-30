from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, viewsets

from apps.rules.models import Rule, RuleCitation


class RuleCitationSerializer(serializers.ModelSerializer):
    class Meta:
        model = RuleCitation
        fields = ("id", "rule", "title", "reference", "url", "excerpt")


class RuleSerializer(serializers.ModelSerializer):
    citations = RuleCitationSerializer(many=True, read_only=True)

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
            "effective_from",
            "effective_to",
            "is_active",
            "created_by",
            "citations",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("rule_id", "created_at", "updated_at")


@extend_schema_view(
    list=extend_schema(tags=["rule"], summary="List rules"),
    retrieve=extend_schema(tags=["rule"], summary="Get rule"),
    create=extend_schema(tags=["rule"], summary="Create rule"),
    update=extend_schema(tags=["rule"], summary="Replace rule"),
    partial_update=extend_schema(tags=["rule"], summary="Update rule"),
    destroy=extend_schema(tags=["rule"], summary="Delete rule"),
)
class RuleViewSet(viewsets.ModelViewSet):
    queryset = Rule.objects.prefetch_related("citations").select_related("payer")
    serializer_class = RuleSerializer
    filterset_fields = (
        "rule_type",
        "workflow_step",
        "payer",
        "is_active",
        "source",
        "organization",
        "action",
        "severity",
    )
    search_fields = ("rule_code", "name", "code")


@extend_schema_view(
    list=extend_schema(tags=["rule"], summary="List rule citations"),
    retrieve=extend_schema(tags=["rule"], summary="Get rule citation"),
    create=extend_schema(tags=["rule"], summary="Create rule citation"),
    update=extend_schema(tags=["rule"], summary="Replace rule citation"),
    partial_update=extend_schema(tags=["rule"], summary="Update rule citation"),
    destroy=extend_schema(tags=["rule"], summary="Delete rule citation"),
)
class RuleCitationViewSet(viewsets.ModelViewSet):
    queryset = RuleCitation.objects.select_related("rule")
    serializer_class = RuleCitationSerializer
    filterset_fields = ("rule",)

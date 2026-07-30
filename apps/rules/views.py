from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.rag.models import EmbeddingChunk, KnowledgeDocument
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
            "id",
            "organization",
            "rule_code",
            "name",
            "rule_type",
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
            "created_by",
            "citations",
            "created_at",
            "updated_at",
        )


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
    filterset_fields = ("rule_type", "payer", "status", "source", "organization")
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

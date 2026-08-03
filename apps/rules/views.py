from rest_framework import serializers, viewsets

from apps.common.nesting import NestedViewMixin
from apps.rules.models import Rule, RuleCitation


class RuleCitationSerializer(serializers.ModelSerializer):
    rule_code = serializers.CharField(source="rule.rule_code", read_only=True)
    claim_id = serializers.IntegerField(source="agent_run.claim_id", read_only=True)

    class Meta:
        model = RuleCitation
        fields = (
            "citation_id",
            "agent_run",
            "claim_id",
            "rule",
            "rule_code",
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
    citations = RuleCitationSerializer(
        source="run_citations", many=True, read_only=True
    )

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


class RuleViewSet(viewsets.ModelViewSet):
    queryset = Rule.objects.prefetch_related("run_citations").select_related("payer")
    serializer_class = RuleSerializer
    filterset_fields = ("rule_type", "payer", "status", "source", "organization")
    search_fields = ("rule_code", "name", "code")


class RuleCitationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = RuleCitation.objects.select_related("rule", "agent_run")
    serializer_class = RuleCitationSerializer
    lookup_field = "citation_id"
    filterset_fields = ("agent_run", "rule", "result")


class ClaimRuleCitationViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = RuleCitation.objects.select_related("rule", "agent_run")
    serializer_class = RuleCitationSerializer
    lookup_field = "citation_id"
    parent_lookups = {"claim_id": "agent_run__claim_id"}
    filterset_fields = ("agent_run", "rule", "result")

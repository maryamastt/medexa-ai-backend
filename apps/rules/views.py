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
    queryset = Rule.objects.prefetch_related("citations").select_related("payer")
    serializer_class = RuleSerializer
    filterset_fields = ("rule_type", "payer", "status", "source", "organization")
    search_fields = ("rule_code", "name", "code")


class RuleCitationViewSet(viewsets.ModelViewSet):
    queryset = RuleCitation.objects.select_related("rule")
    serializer_class = RuleCitationSerializer
    filterset_fields = ("rule",)

"""Agent API — Agent/AgentRun/HumanReview removed; remaining surfaces use new models."""

from rest_framework import serializers, status, viewsets
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.agents.models import AgentDecision, Divergence, GraduationCell, TrustGraduation


class GoneView(APIView):
    """HTTP 410 for deleted AgentRun / HumanReview endpoints."""

    def get(self, request, *args, **kwargs):
        return Response(
            {"detail": "This resource was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )

    def post(self, request, *args, **kwargs):
        return self.get(request, *args, **kwargs)

    def put(self, request, *args, **kwargs):
        return self.get(request, *args, **kwargs)

    def patch(self, request, *args, **kwargs):
        return self.get(request, *args, **kwargs)

    def delete(self, request, *args, **kwargs):
        return self.get(request, *args, **kwargs)


# Back-compat names referenced by urls.py
AgentRunViewSet = GoneView
HumanReviewViewSet = GoneView
AgentViewSet = GoneView


class AgentDecisionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AgentDecision
        fields = (
            "id",
            "tenant",
            "case",
            "agent",
            "decision",
            "explanation",
            "rule_cited",
            "readiness_score",
            "model_invocation_id",
            "inputs_ref",
            "created_at",
        )
        read_only_fields = fields


class DivergenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Divergence
        fields = (
            "id",
            "tenant",
            "case",
            "shadow_comparison",
            "agent",
            "payer",
            "status",
            "detected_at",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields


class TrustGraduationSerializer(serializers.ModelSerializer):
    class Meta:
        model = TrustGraduation
        fields = (
            "id",
            "tenant",
            "agent_id",
            "payer",
            "mode",
            "accuracy",
            "cases",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields


class AgentDecisionViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AgentDecision.objects.select_related("case", "tenant")
    serializer_class = AgentDecisionSerializer
    filterset_fields = ("case", "agent", "tenant")


class DivergenceViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Divergence.objects.select_related("case", "shadow_comparison", "tenant")
    serializer_class = DivergenceSerializer
    filterset_fields = ("case", "status", "agent", "payer")


class TrustGraduationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = GraduationCell.objects.all()
    serializer_class = TrustGraduationSerializer
    filterset_fields = ("agent_id", "payer", "mode")

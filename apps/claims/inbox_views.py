from django.db.models import F
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, viewsets

from apps.claims.models import InboxItem


class InboxItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = InboxItem
        fields = (
            "id",
            "organization",
            "item_type",
            "title",
            "subtitle",
            "claim",
            "payer",
            "agent_recommendation",
            "priority",
            "status",
            "sla_due_at",
            "assigned_to",
            "tab_key",
            "created_at",
            "updated_at",
        )


@extend_schema_view(
    list=extend_schema(
        tags=["inbox"],
        summary="List inbox items (SLA deadline ascending)",
    ),
    retrieve=extend_schema(tags=["inbox"], summary="Get inbox item"),
)
class InboxItemViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = InboxItem.objects.select_related(
        "organization", "claim", "payer", "assigned_to"
    ).order_by(F("sla_due_at").asc(nulls_last=True), "-id")
    serializer_class = InboxItemSerializer
    filterset_fields = ("status", "item_type", "tab_key", "organization", "claim")

from rest_framework import serializers

from apps.audit.models import AuditEvent


class AuditEventSerializer(serializers.ModelSerializer):
    hash = serializers.SerializerMethodField()
    prev_hash = serializers.SerializerMethodField()

    class Meta:
        model = AuditEvent
        fields = (
            "id",
            "tenant",
            "case",
            "actor",
            "action",
            "detail",
            "reason_category",
            "reason_notes",
            "occurred_at",
            "sequence",
            "prev_hash",
            "hash",
        )

    def get_hash(self, obj) -> str:
        return obj.hash.hex() if obj.hash else ""

    def get_prev_hash(self, obj) -> str:
        return obj.prev_hash.hex() if obj.prev_hash else ""

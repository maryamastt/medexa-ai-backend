from rest_framework import serializers

from .models import AuditLog


class AuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditLog
        fields = ["id", "encounter_id", "action", "actor", "details", "created_at"]
        read_only_fields = fields

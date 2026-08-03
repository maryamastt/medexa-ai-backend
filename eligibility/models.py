import uuid

from django.core.exceptions import ValidationError
from django.db import models


class AgentDecision(models.Model):
    """PHI-minimized record of an agent's decision."""

    request_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    claim_id = models.CharField(max_length=100, db_index=True)
    encounter_id = models.CharField(max_length=100, db_index=True)
    agent_name = models.CharField(max_length=80, default="Eligibility Agent")
    decision = models.CharField(max_length=32)
    resulting_claim_status = models.CharField(max_length=64)
    applied_rules = models.JSONField(default=list)
    requires_human_review = models.BooleanField(default=False)
    next_action = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.claim_id}: {self.decision}"


class AuditEvent(models.Model):
    """Append-only, sanitized audit record for an Eligibility Agent transition."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    event_type = models.CharField(max_length=100)
    request_id = models.UUIDField(db_index=True)
    claim_id = models.CharField(max_length=100, db_index=True)
    encounter_id = models.CharField(max_length=100, db_index=True)
    previous_status = models.CharField(max_length=64, blank=True)
    new_status = models.CharField(max_length=64)
    result = models.CharField(max_length=32)
    mock_scenario = models.CharField(max_length=64)
    timestamp = models.DateTimeField(auto_now_add=True)
    sanitized_metadata = models.JSONField(default=dict)

    class Meta:
        ordering = ["-timestamp"]

    def save(self, *args, **kwargs):
        if self.pk and AuditEvent.objects.filter(pk=self.pk).exists():
            raise ValidationError("Audit events are append-only and cannot be updated.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError("Audit events are append-only and cannot be deleted.")

    def __str__(self) -> str:
        return f"{self.event_type}: {self.claim_id}"

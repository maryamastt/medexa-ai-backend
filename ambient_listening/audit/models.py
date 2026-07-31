import uuid

from django.db import models


class AuditLog(models.Model):
    """
    Append-only record of every important action in the system.
    Never updated or deleted after creation.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter_id = models.UUIDField(null=True, blank=True, db_index=True)
    action = models.CharField(max_length=100, db_index=True)
    actor = models.CharField(max_length=100, default="system")
    details = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"[{self.created_at}] {self.action} by {self.actor}"

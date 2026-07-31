import uuid

from django.db import models

from ambient_listening.display_codes import DisplayCodedMixin


class DisplayCodeCounter(models.Model):
    """Per-prefix incrementing counter used to allocate model sequence_id values."""

    prefix = models.CharField(max_length=8, primary_key=True)
    value = models.PositiveIntegerField(default=0)

    def __str__(self):
        return f"{self.prefix}={self.value}"


class Encounter(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "EN"

    class Status(models.TextChoices):
        SCHEDULED = "scheduled", "Scheduled"
        IN_PROGRESS = "in_progress", "In Progress"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    class Language(models.TextChoices):
        AR = "ar", "Arabic"
        EN = "en", "English"
        MIXED = "mixed", "Mixed"
        UNKNOWN = "unknown", "Unknown"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    patient_id = models.CharField(max_length=100)
    clinician_id = models.CharField(max_length=100)
    clinic_id = models.CharField(max_length=100, blank=True, null=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.SCHEDULED)
    primary_language_hint = models.CharField(
        max_length=10, choices=Language.choices, default=Language.UNKNOWN
    )
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"Encounter {self.display_code or self.id} ({self.status})"

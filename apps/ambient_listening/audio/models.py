import uuid

from django.db import models

from apps.ambient_listening.ambient_listening.display_codes import DisplayCodedMixin
from apps.encounters.models import Encounter


class AudioSession(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "AS"

    class Status(models.TextChoices):
        RECORDING = "recording", "Recording"
        PAUSED = "paused", "Paused"
        STOPPED = "stopped", "Stopped"
        PROCESSING = "processing", "Processing"
        COMPLETED = "completed", "Completed"
        FAILED = "failed", "Failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter = models.ForeignKey(Encounter, on_delete=models.CASCADE, related_name="audio_sessions")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.RECORDING)
    device_info = models.JSONField(null=True, blank=True)
    started_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-started_at"]

    def __str__(self):
        return f"AudioSession {self.display_code or self.id} ({self.status})"


class AudioSegment(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "SG"

    class UploadStatus(models.TextChoices):
        PENDING = "pending", "Pending"
        UPLOADED = "uploaded", "Uploaded"
        FAILED = "failed", "Failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    audio_session = models.ForeignKey(AudioSession, on_delete=models.CASCADE, related_name="segments")
    sequence_number = models.PositiveIntegerField()
    storage_path = models.CharField(max_length=500)
    start_offset_ms = models.PositiveIntegerField()
    end_offset_ms = models.PositiveIntegerField()
    duration_ms = models.PositiveIntegerField()
    upload_status = models.CharField(
        max_length=20, choices=UploadStatus.choices, default=UploadStatus.PENDING
    )
    checksum = models.CharField(max_length=128, blank=True, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["audio_session", "sequence_number"]
        unique_together = ["audio_session", "sequence_number"]

    def __str__(self):
        return f"AudioSegment {self.display_code or self.sequence_number} of {self.audio_session_id}"

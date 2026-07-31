import uuid

from django.db import models

from apps.ambient_listening.ambient_listening.display_codes import DisplayCodedMixin
from apps.ambient_listening.audio.models import AudioSegment


class TranscriptSegment(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "TR"

    class Language(models.TextChoices):
        AR = "ar", "Arabic"
        EN = "en", "English"
        MIXED = "mixed", "Mixed"

    class Speaker(models.TextChoices):
        DOCTOR = "doctor", "Doctor"
        PATIENT = "patient", "Patient"
        UNKNOWN = "unknown", "Unknown"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    audio_segment = models.ForeignKey(
        AudioSegment, on_delete=models.CASCADE, related_name="transcript_segments"
    )
    # Kept verbatim, mixed-language, never translated -- this is the legal record of what was said.
    text = models.TextField()
    language_detected = models.CharField(max_length=10, choices=Language.choices, default=Language.EN)
    speaker_label = models.CharField(
        max_length=10, choices=Speaker.choices, default=Speaker.UNKNOWN
    )
    asr_confidence = models.FloatField(null=True, blank=True)
    # e.g. "mock-v1", later "whisper-large-v3-turbo-2026-01" -- needed for the audit trail.
    model_version = models.CharField(max_length=100, default="mock-v1")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"TranscriptSegment {self.display_code or self.id} ({self.language_detected})"

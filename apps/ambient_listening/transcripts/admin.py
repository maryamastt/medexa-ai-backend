from django.contrib import admin

from .models import TranscriptSegment


@admin.register(TranscriptSegment)
class TranscriptSegmentAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "audio_segment",
        "language_detected",
        "speaker_label",
        "asr_confidence",
        "model_version",
        "created_at",
    )
    list_filter = ("language_detected", "speaker_label", "model_version", "created_at")
    search_fields = ("display_code", "id", "text", "audio_segment__display_code")
    raw_id_fields = ("audio_segment",)
    readonly_fields = ("id", "sequence_id", "display_code", "created_at")
    ordering = ("-created_at",)

from django.contrib import admin

from .models import AudioSegment, AudioSession


class AudioSegmentInline(admin.TabularInline):
    model = AudioSegment
    extra = 0
    readonly_fields = ("id", "display_code", "sequence_id", "created_at")
    fields = (
        "display_code",
        "sequence_number",
        "storage_path",
        "start_offset_ms",
        "end_offset_ms",
        "duration_ms",
        "upload_status",
        "checksum",
    )


@admin.register(AudioSession)
class AudioSessionAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "encounter",
        "status",
        "started_at",
        "ended_at",
        "updated_at",
    )
    list_filter = ("status", "started_at")
    search_fields = ("display_code", "id", "encounter__display_code", "encounter__id")
    raw_id_fields = ("encounter",)
    readonly_fields = ("id", "sequence_id", "display_code", "started_at", "updated_at")
    inlines = [AudioSegmentInline]
    ordering = ("-started_at",)


@admin.register(AudioSegment)
class AudioSegmentAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "audio_session",
        "sequence_number",
        "duration_ms",
        "upload_status",
        "created_at",
    )
    list_filter = ("upload_status", "created_at")
    search_fields = ("display_code", "id", "storage_path", "audio_session__display_code")
    raw_id_fields = ("audio_session",)
    readonly_fields = ("id", "sequence_id", "display_code", "created_at")
    ordering = ("audio_session", "sequence_number")

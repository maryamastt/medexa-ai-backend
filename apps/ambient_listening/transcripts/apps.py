from django.apps import AppConfig


class TranscriptsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.ambient_listening.transcripts"
    label = "ambient_transcripts"
    verbose_name = "Ambient Transcripts"

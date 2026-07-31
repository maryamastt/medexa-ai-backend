from django.apps import AppConfig


class AudioConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.ambient_listening.audio"
    label = "ambient_audio"
    verbose_name = "Ambient Audio"

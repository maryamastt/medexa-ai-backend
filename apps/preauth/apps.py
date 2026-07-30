from django.apps import AppConfig


class PreauthConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.preauth"
    label = "preauth"
    verbose_name = "Pre-Authorization"

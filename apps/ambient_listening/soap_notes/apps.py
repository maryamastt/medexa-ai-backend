from django.apps import AppConfig


class SoapNotesConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.ambient_listening.soap_notes"
    label = "ambient_soap_notes"
    verbose_name = "Ambient SOAP Notes"

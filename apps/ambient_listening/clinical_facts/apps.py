from django.apps import AppConfig


class ClinicalFactsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.ambient_listening.clinical_facts"
    label = "ambient_clinical_facts"
    verbose_name = "Ambient Clinical Facts"

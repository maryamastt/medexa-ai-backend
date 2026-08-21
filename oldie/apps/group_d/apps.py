from django.apps import AppConfig


class GroupDConfig(AppConfig):
    """
    Group D — canonical FHIR R4 resource models (WP-32...WP-41).

    See apps/group_d/README.md and
    MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md for scope and phase plan.
    """

    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.group_d"
    label = "group_d"

    def ready(self):
        # Populates the WP-41 profile registry so every canonical write can be
        # validated the same way, regardless of which mapper produced it.
        from apps.group_d.validation import bootstrap

        bootstrap.register_all()

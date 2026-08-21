from django.conf import settings
from django.core.checks import Error, register


@register()
def eligibility_deployment_checks(app_configs, **kwargs):
    errors = []
    environment = settings.DEPLOYMENT_ENVIRONMENT
    if environment in {"production", "prod"} and not settings.AUTH_REQUIRED:
        errors.append(Error("Production cannot disable authentication.", id="medexa.E001"))
    if environment in {"production", "prod"} and (
        settings.ELIGIBILITY_ENABLE_MOCK_SCENARIOS or settings.ELIGIBILITY_QA_MODE
    ):
        errors.append(Error("Mock Eligibility scenarios cannot be enabled in production.", id="medexa.E002"))
    if settings.MODEL_PROVIDER == "bedrock" and not settings.BEDROCK_REGION:
        errors.append(Error("BEDROCK_REGION is required for MODEL_PROVIDER=bedrock.", id="medexa.E003"))
    if settings.PAYER_PROVIDER not in {"mock", "edch"} and not settings.PAYER_GATEWAY_CLASS:
        errors.append(Error("PAYER_GATEWAY_CLASS is required for a non-mock payer provider.", id="medexa.E004"))
    if settings.PAYER_PROVIDER == "edch":
        from apps.integrations.edch.conf import get_edch_settings
        from apps.integrations.edch.exceptions import EdchConfigurationError

        try:
            edch = get_edch_settings()
            if environment in {"production", "prod"} and edch.environment != "PRODUCTION":
                errors.append(Error("Production EDCH must use EDCH_ENVIRONMENT=PRODUCTION.", id="medexa.E006"))
        except EdchConfigurationError as exc:
            errors.append(Error(str(exc), id="medexa.E005"))
    return errors

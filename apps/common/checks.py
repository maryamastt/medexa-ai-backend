from django.conf import settings
from django.core.checks import Error, register


@register()
def eligibility_deployment_checks(app_configs, **kwargs):
    errors = []
    environment = settings.DEPLOYMENT_ENVIRONMENT
    if environment in {"production", "prod"} and not settings.AUTH_REQUIRED:
        errors.append(Error("Production cannot disable authentication.", id="medexa.E001"))
    if environment in {"production", "prod"} and settings.ELIGIBILITY_ENABLE_MOCK_SCENARIOS:
        errors.append(Error("Mock Eligibility scenarios cannot be enabled in production.", id="medexa.E002"))
    if settings.MODEL_PROVIDER == "bedrock" and not settings.BEDROCK_REGION:
        errors.append(Error("BEDROCK_REGION is required for MODEL_PROVIDER=bedrock.", id="medexa.E003"))
    if settings.PAYER_PROVIDER != "mock" and not settings.PAYER_GATEWAY_CLASS:
        errors.append(Error("PAYER_GATEWAY_CLASS is required for a non-mock payer provider.", id="medexa.E004"))
    return errors

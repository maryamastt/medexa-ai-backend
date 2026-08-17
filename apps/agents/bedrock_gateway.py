"""AWS Bedrock implementation of the provider-neutral structured model boundary."""

import json
from time import monotonic
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from apps.common.deidentification import assert_outbound_phi_safe
from .model_gateway import ModelGateway, ModelGatewayError, ModelGatewayTimeout, ModelOutputError, ModelUsage, StructuredModelResult
from .model_registry import get_model_task


class BedrockModelGateway(ModelGateway):
    provider_alias = "bedrock"

    def __init__(self, client=None):
        self.client = client or self._build_client()

    @staticmethod
    def _build_client():
        region = settings.BEDROCK_REGION
        if not region:
            raise ImproperlyConfigured("BEDROCK_REGION is required.")
        if settings.BEDROCK_REQUIRE_IN_REGION and not settings.BEDROCK_ALLOW_CROSS_REGION and region not in settings.BEDROCK_ALLOWED_REGIONS:
            raise ImproperlyConfigured("BEDROCK_REGION is outside BEDROCK_ALLOWED_REGIONS.")
        try:
            import boto3
            from botocore.config import Config
        except ImportError as exc:
            raise ImproperlyConfigured("Install boto3 to use MODEL_PROVIDER=bedrock.") from exc
        return boto3.client(
            "bedrock-runtime", region_name=region,
            config=Config(connect_timeout=settings.BEDROCK_TIMEOUT_SECONDS, read_timeout=settings.BEDROCK_TIMEOUT_SECONDS, retries={"max_attempts": settings.BEDROCK_MAX_ATTEMPTS, "mode": "standard"}),
        )

    def generate_structured(self, *, task, input_data, response_schema, max_output_tokens, temperature, timeout_seconds, metadata):
        assert_outbound_phi_safe(input_data)
        config = get_model_task(task)
        if not config.model_identifier:
            raise ImproperlyConfigured("A Bedrock model ID is required.")
        body = {
            "anthropic_version": "bedrock-2023-05-31",
            "max_tokens": min(max_output_tokens, settings.MODEL_GATEWAY_MAX_OUTPUT_TOKENS),
            "temperature": temperature,
            "system": config.system_prompt,
            "messages": [{"role": "user", "content": [{"type": "text", "text": json.dumps({"input": input_data, "responseSchema": response_schema})}]}],
        }
        started = monotonic()
        try:
            kwargs = {"modelId": config.model_identifier, "body": json.dumps(body), "accept": "application/json", "contentType": "application/json"}
            if settings.BEDROCK_GUARDRAIL_ID:
                kwargs.update(guardrailIdentifier=settings.BEDROCK_GUARDRAIL_ID, guardrailVersion=settings.BEDROCK_GUARDRAIL_VERSION)
            response = self.client.invoke_model(**kwargs)
            payload = json.loads(response["body"].read())
        except TimeoutError as exc:
            raise ModelGatewayTimeout("bedrock_timeout") from exc
        except Exception as exc:
            raise ModelGatewayError("bedrock_request_failed") from exc
        try:
            text = payload["content"][0]["text"]
            output = json.loads(text)
            if not isinstance(output, dict):
                raise TypeError
        except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
            raise ModelOutputError("bedrock_invalid_structured_output") from exc
        usage = payload.get("usage", {})
        return StructuredModelResult(output, ModelUsage(
            model_alias=config.model_identifier,
            input_tokens=int(usage.get("input_tokens", 0)),
            output_tokens=int(usage.get("output_tokens", 0)),
            total_tokens=int(usage.get("input_tokens", 0)) + int(usage.get("output_tokens", 0)),
            latency_ms=int((monotonic() - started) * 1000),
            request_id=response.get("ResponseMetadata", {}).get("RequestId", ""),
            guardrail_status="configured" if settings.BEDROCK_GUARDRAIL_ID else "not_configured",
        ))

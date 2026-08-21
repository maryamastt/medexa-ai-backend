from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.utils.module_loading import import_string


@dataclass(frozen=True)
class ModelUsage:
    model_alias: str = "none"
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    latency_ms: int = 0
    request_id: str = ""
    guardrail_status: str = "not_configured"


@dataclass(frozen=True)
class StructuredModelResult:
    output: dict[str, Any]
    usage: ModelUsage = field(default_factory=ModelUsage)


class ModelGatewayError(RuntimeError):
    category = "provider_error"
class ModelGatewayTimeout(ModelGatewayError):
    category = "timeout"
class ModelGuardrailBlocked(ModelGatewayError):
    category = "guardrail_blocked"
class ModelOutputError(ModelGatewayError):
    category = "invalid_output"
class ModelPhiViolation(ModelGatewayError):
    category = "phi_safety_rejected"


class ModelGateway(ABC):
    available = True
    unavailable_reason = ""
    provider_alias = "configured"

    @abstractmethod
    def generate_structured(self, **kwargs) -> StructuredModelResult:
        raise NotImplementedError


class NoModelGateway(ModelGateway):
    available = False
    provider_alias = "none"
    def __init__(self, reason="model_gateway_not_configured"):
        self.unavailable_reason = reason
    def generate_structured(self, **kwargs):
        raise ModelGatewayError(self.unavailable_reason)


class DeterministicMockModelGateway(ModelGateway):
    provider_alias = "mock"
    def generate_structured(self, **kwargs):
        data = kwargs["input_data"]
        outcome = data.get("deterministicOutcome", "PENDING")
        failed = [item["type"] for item in data.get("checks", []) if item.get("result") == "FAIL"]
        return StructuredModelResult(
            output={
                "classification": "RULES_CONFIRMED" if outcome not in {"AMBIGUOUS", "PENDING"} else "ABSTAINED",
                "explanation": f"Deterministic checks produced {outcome}." + (f" Failed checks: {', '.join(failed)}." if failed else ""),
                "evidenceSummary": f"Four deterministic checks evaluated; {len(failed)} failed.",
                "citations": data.get("citations", [])[:5],
                "uncertainties": data.get("uncertainFields", [])[:10],
                "abstained": outcome in {"AMBIGUOUS", "PENDING"},
                "abstentionReason": "insufficient_safe_context" if outcome in {"AMBIGUOUS", "PENDING"} else "",
            },
            usage=ModelUsage(model_alias="mock-eligibility-reasoning", latency_ms=1, request_id="mock-reasoning-request"),
        )


def get_model_gateway() -> ModelGateway:
    provider = getattr(settings, "MODEL_PROVIDER", "mock").strip().lower()
    if provider == "mock":
        return DeterministicMockModelGateway()
    if provider == "bedrock":
        from apps.agents.bedrock_gateway import BedrockModelGateway
        return BedrockModelGateway()
    path = getattr(settings, "MODEL_GATEWAY_CLASS", "").strip()
    if not path:
        return NoModelGateway()
    gateway = import_string(path)()
    if not isinstance(gateway, ModelGateway):
        raise ImproperlyConfigured("MODEL_GATEWAY_CLASS must implement ModelGateway.")
    return gateway

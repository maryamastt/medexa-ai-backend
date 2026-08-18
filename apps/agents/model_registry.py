from dataclasses import dataclass
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured


ELIGIBILITY_REASONING_PROMPT = """You provide advisory Eligibility reasoning only.
Deterministic checks and outcome are authoritative and immutable. Never change eligibility,
readiness, authorization, referral, or routing. Never infer missing payer facts. Return only JSON."""


@dataclass(frozen=True, slots=True)
class ModelTaskConfig:
    task: str
    model_identifier: str
    prompt_version: str
    system_prompt: str


def get_model_task(task: str) -> ModelTaskConfig:
    if task not in {"eligibility.classification", "eligibility.explanation"}:
        raise ImproperlyConfigured(f"Unknown model task '{task}'.")
    model = (settings.ELIGIBILITY_CLASSIFICATION_MODEL_ID if task.endswith("classification") else settings.ELIGIBILITY_EXPLANATION_MODEL_ID) or settings.BEDROCK_MODEL_ID
    return ModelTaskConfig(task, model, settings.ELIGIBILITY_REASONING_PROMPT_VERSION, ELIGIBILITY_REASONING_PROMPT)

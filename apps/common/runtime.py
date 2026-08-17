"""Provider-neutral workflow and event boundaries."""

from dataclasses import dataclass, field
from typing import Any, Callable, Protocol, TypeVar
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.utils.module_loading import import_string

T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class DomainEvent:
    name: str
    payload: dict[str, Any]
    metadata: dict[str, Any] = field(default_factory=dict)


class EventPublisher(Protocol):
    def publish(self, event: DomainEvent) -> None: ...


class NoOpEventPublisher:
    def publish(self, event):
        return None


class LocalWorkflowOrchestrator:
    def run(self, operation: str, work: Callable[[], T], *, metadata=None) -> T:
        return work()
    def wait_for_human(self, operation: str, *, correlation_id: str, metadata=None):
        return {"status": "AWAITING_HUMAN", "correlationId": correlation_id}


def _custom(path, capability):
    if not path:
        raise ImproperlyConfigured(f"A class path is required for {capability}.")
    return import_string(path)()


def get_event_publisher():
    provider = settings.EVENT_PROVIDER
    return NoOpEventPublisher() if provider == "noop" else _custom(settings.EVENT_PUBLISHER_CLASS, "event publishing")


def get_workflow_orchestrator():
    provider = settings.WORKFLOW_PROVIDER
    return LocalWorkflowOrchestrator() if provider == "local" else _custom(settings.WORKFLOW_ORCHESTRATOR_CLASS, "workflow orchestration")

"""
Pre-Auth Agent ports (hexagonal) — Group G WP-61…67.

Domain depends on these Protocols, never on Django HTTP, Bedrock SDKs, or DHPO.
Same industry pattern as Group D `FhirStore`: swap Memory → Django → AWS later
without rewriting the assess pipeline.
"""

from __future__ import annotations

from typing import Any, Mapping, Protocol, runtime_checkable
from uuid import UUID

from apps.preauth.types import (
    AssessCommand,
    AssessResult,
    ClinicalSnapshot,
    NarrativeResult,
    RuleLayerBundle,
    ScoreResult,
    Step1Result,
)


@runtime_checkable
class SnapshotPort(Protocol):
    """WP-61: freeze ServiceOrder clinical facts into an immutable snapshot."""

    def freeze(self, *, tenant_id: UUID, order_id: UUID) -> ClinicalSnapshot: ...


@runtime_checkable
class PolicyDiscoveryPort(Protocol):
    """WP-62: pure prior_auth_policy table read — no medical judgement."""

    def discover(self, snapshot: ClinicalSnapshot) -> Step1Result: ...


@runtime_checkable
class RulesEnginePort(Protocol):
    """WP-63/64/65: Group K evaluate_rules — rules decide, never the LLM."""

    def evaluate(self, snapshot: ClinicalSnapshot) -> RuleLayerBundle: ...


@runtime_checkable
class ChecklistPort(Protocol):
    """Build DocumentRequirement rows from policy required_docs + snapshot."""

    def build_missing(
        self, snapshot: ClinicalSnapshot, *, required_docs: list[str]
    ) -> list[str]: ...


@runtime_checkable
class ScorerPort(Protocol):
    """WP-67: deterministic hybrid readiness / approval-likelihood."""

    def score(
        self,
        *,
        snapshot: ClinicalSnapshot,
        step1: Step1Result,
        rules: RuleLayerBundle,
        missing_documents: list[str],
        near_sla_breach: bool = False,
    ) -> ScoreResult: ...


@runtime_checkable
class NarrativePort(Protocol):
    """WP-66: Claude explains — never decides (HLD §3.1 / LLD §7.1)."""

    def explain(
        self,
        *,
        snapshot: ClinicalSnapshot,
        step1: Step1Result,
        rules: RuleLayerBundle,
        score: ScoreResult,
        correlation_id: str,
    ) -> NarrativeResult: ...


@runtime_checkable
class AssessPersistencePort(Protocol):
    """Transactional write of AuthorizationRequest + RuleLayerResult + order pointers."""

    def save_assessment(self, result: AssessResult) -> AssessResult: ...


@runtime_checkable
class PreAuthAssessPort(Protocol):
    """Public agent entry — one command in, one auditable result out."""

    def assess(self, command: AssessCommand) -> AssessResult: ...


@runtime_checkable
class HitlPort(Protocol):
    """PA-5: human accept / override / escalate — wait state, not transmit."""

    def apply(self, command: Any) -> Any: ...


@runtime_checkable
class SubmitPort(Protocol):
    """PA-6/7: HITL-accepted → Claim(preauthorization) → Prior.Request rail."""

    def submit(self, command: Any) -> Any: ...


@runtime_checkable
class RailPort(Protocol):
    """PA-7: BRVR preflight + idempotent Prior.Request upload."""

    def submit_prior_request(
        self,
        *,
        snapshot: ClinicalSnapshot,
        idempotency_key: str,
        disposition: str = "PRODUCTION",
    ) -> Any: ...


# Open structural typing for facts bags (agentic tool context)
Facts = Mapping[str, Any]

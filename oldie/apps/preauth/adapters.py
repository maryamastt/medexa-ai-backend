"""
Django adapters implementing Pre-Auth ports (hexagonal wiring).

Agentic: the assess pipeline depends on ports; this module is the composition
root for production. Tests inject Memory/Fake ports instead.
"""

from __future__ import annotations

from uuid import UUID

from apps.preauth.checklist import missing_documents_for
from apps.preauth.narrative import explain_with_optional_model_log
from apps.preauth.persistence import persist_assessment
from apps.preauth.scoring import score_assessment
from apps.preauth.snapshot import freeze_order
from apps.preauth.step1_discovery import discover_requirement
from apps.preauth.step2_rules import evaluate_for_snapshot
from apps.preauth.types import (
    AssessResult,
    ClinicalSnapshot,
    NarrativeResult,
    RuleLayerBundle,
    ScoreResult,
    Step1Result,
)


class DjangoSnapshotAdapter:
    def freeze(self, *, tenant_id: UUID, order_id: UUID) -> ClinicalSnapshot:
        return freeze_order(tenant_id=tenant_id, order_id=order_id)


class DjangoPolicyDiscoveryAdapter:
    def discover(self, snapshot: ClinicalSnapshot) -> Step1Result:
        return discover_requirement(snapshot)


class DjangoRulesEngineAdapter:
    def evaluate(self, snapshot: ClinicalSnapshot) -> RuleLayerBundle:
        return evaluate_for_snapshot(snapshot)


class DjangoChecklistAdapter:
    def build_missing(
        self, snapshot: ClinicalSnapshot, *, required_docs: list[str]
    ) -> list[str]:
        return missing_documents_for(snapshot, required_docs=required_docs)


class DjangoScorerAdapter:
    def score(
        self,
        *,
        snapshot: ClinicalSnapshot,
        step1: Step1Result,
        rules: RuleLayerBundle,
        missing_documents: list[str],
        near_sla_breach: bool = False,
    ) -> ScoreResult:
        return score_assessment(
            snapshot=snapshot,
            step1=step1,
            rules=rules,
            missing_documents=missing_documents,
            near_sla_breach=near_sla_breach,
        )


class DjangoNarrativeAdapter:
    def explain(
        self,
        *,
        snapshot: ClinicalSnapshot,
        step1: Step1Result,
        rules: RuleLayerBundle,
        score: ScoreResult,
        correlation_id: str,
    ) -> NarrativeResult:
        from django.conf import settings as dj_settings

        return explain_with_optional_model_log(
            tenant_id=snapshot.tenant_id,
            snapshot=snapshot,
            step1=step1,
            rules=rules,
            score=score,
            correlation_id=correlation_id,
            use_model=bool((getattr(dj_settings, "GROQ_API_KEY", None) or "").strip()),
        )


class DjangoAssessPersistenceAdapter:
    def save_assessment(self, result: AssessResult) -> AssessResult:
        return persist_assessment(result=result, actor="system")


class DjangoHitlAdapter:
    def apply(self, command):
        from apps.preauth.hitl import apply_hitl

        return apply_hitl(command)


class DjangoSubmitAdapter:
    def submit(self, command):
        from apps.preauth.submit import submit_authorization

        return submit_authorization(command)


class MemoryRailAdapter:
    """Simulated DHPO ΓÇö swap for SOAP/PKI adapter without changing submit.py."""

    def submit_prior_request(
        self,
        *,
        snapshot: ClinicalSnapshot,
        idempotency_key: str,
        disposition: str = "PRODUCTION",
    ):
        from apps.preauth.rail import submit_prior_request

        return submit_prior_request(
            snapshot=snapshot,
            idempotency_key=idempotency_key,
            disposition=disposition,
        )

"""
Immutable value objects for the Pre-Auth assess pipeline.

CS: frozen dataclasses + slots = cheap value objects, hashable for caches/tests,
no accidental mutation after snapshot (event-sourcing friendly).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum
from typing import Any
from uuid import UUID


class Recommendation(str, Enum):
    """Compose output after Step 1+2 + score (API / reviewer console)."""

    READY = "Ready"
    PARTIAL = "Partial"
    MISSING_INFO = "MissingInfo"
    BLOCKED = "Blocked"
    ESCALATE = "Escalate"
    NOT_REQUIRED = "NotRequired"


@dataclass(frozen=True, slots=True)
class ClinicalSnapshot:
    """
    WP-61 frozen source of truth for one assess run.
    Never mutate — re-assess creates a new AuthorizationRequest version.
    """

    tenant_id: UUID
    order_id: UUID
    patient_id: UUID
    visit_id: UUID | None
    encounter_id: UUID | None
    facility_id: str
    clinician_id: str
    department: str
    service_code: str
    service_label: str
    payer_code: str | None
    coverage_id: UUID | None
    emirate: str | None
    diagnoses: tuple[str, ...] = ()
    facts: dict[str, Any] = field(default_factory=dict)
    frozen_at: datetime | None = None

    def as_rule_facts(self) -> dict[str, Any]:
        """Facts bag for Group K evaluate_condition (dotted paths)."""
        return {
            **self.facts,
            "service_code": self.service_code,
            "facility_id": self.facility_id,
            "clinician_id": self.clinician_id,
            "department": self.department,
            "payer": self.payer_code,
            "diagnosis_codes": list(self.diagnoses),
            "documents": self.facts.get("documents") or {},
        }


@dataclass(frozen=True, slots=True)
class Step1Result:
    """WP-62 auth discovery — five outcomes; never invent Required/NotRequired."""

    requirement: str
    policy_id: UUID | None
    policy_ref: str | None
    required_docs: tuple[str, ...]
    condition: str | None
    reason: str


@dataclass(frozen=True, slots=True)
class RuleCitationView:
    source: str
    code: str
    outcome: str
    text: str
    layer: str
    rule_id: UUID | None = None
    ruleset_version: str = ""


@dataclass(frozen=True, slots=True)
class RuleLayerBundle:
    """Group K evaluate_rules projection for persistence + scoring."""

    overall_outcome: str
    as_of: date
    citations: tuple[RuleCitationView, ...]
    needs_escalation: bool
    blocked: bool


@dataclass(frozen=True, slots=True)
class ScoreResult:
    """WP-67 advisory scores — never the system of record for the decision."""

    readiness: int
    payer_approval_rate: int
    approval_likelihood: int
    top_factors: tuple[str, ...]
    deductions: dict[str, int]


@dataclass(frozen=True, slots=True)
class NarrativeResult:
    """WP-66 explain-only. deciding_agent remains rule/human/system."""

    text: str
    unavailable: bool
    model_invocation_id: UUID | None
    cited_excerpts: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class AssessCommand:
    tenant_id: UUID
    order_id: UUID
    actor: str
    correlation_id: str
    near_sla_breach: bool = False
    include_narrative: bool = True


@dataclass(frozen=True, slots=True)
class AssessResult:
    """Full assess output — persisted + returned on API Spec POST .../assess."""

    authorization_request_id: UUID | None
    order_id: UUID
    correlation_id: str
    snapshot: ClinicalSnapshot
    step1: Step1Result
    rules: RuleLayerBundle
    missing_documents: tuple[str, ...]
    score: ScoreResult
    narrative: NarrativeResult
    recommendation: Recommendation
    review_status: str
    submission_status: str
    release_state: str

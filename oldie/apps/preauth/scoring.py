"""
WP-67 — Approval-likelihood / readiness scoring (deterministic hybrid).

AI/ML: this is an *advisory* scorer (feature → risk), not a decision model.
The decision lattice remains Group K worst-wins. Later swap historical P for a
calibrated ML estimate behind the same ScorerPort without changing assess.

Formula (Medexa pipeline doc):
  Base = round(0.55 * R + 0.45 * P)
  Final = clamp(Base - ΔRisk - ΔDocs - ΔDecision - ΔSLA, 5, 98)
"""

from __future__ import annotations

from apps.common.enums import AuthRequirement, RuleLayerOutcome
from apps.preauth.types import (
    ClinicalSnapshot,
    RuleLayerBundle,
    ScoreResult,
    Step1Result,
)

# Seeded payer historical approval rates (%) until PayerStats wiring (ML-ready).
_DEFAULT_PAYER_RATES: dict[str, int] = {
    "SUKOON": 90,
    "ENAYA": 79,
    "DAMAN": 85,
    "NAS": 82,
    "OMAN": 80,
}
_FALLBACK_P = 75


def _clamp(n: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, n))


def readiness_from_docs(
    *,
    required_docs: tuple[str, ...] | list[str],
    missing_documents: list[str] | tuple[str, ...],
    rules: RuleLayerBundle,
) -> int:
    """
    Completeness score R ∈ [0, 100].
    CS: O(1) arithmetic — no model call on the hot path.
    """
    required = list(required_docs)
    missing = list(missing_documents)
    if not required:
        base = 88
    else:
        provided = max(0, len(required) - len(missing))
        base = int(round(100 * provided / len(required)))

    if rules.blocked:
        base = min(base, 44)
    elif rules.overall_outcome == RuleLayerOutcome.WARNING:
        base = min(base, 70)
    return _clamp(base, 0, 100)


def payer_rate(payer_code: str | None) -> int:
    if not payer_code:
        return _FALLBACK_P
    return _DEFAULT_PAYER_RATES.get(payer_code.upper(), _FALLBACK_P)


def risk_deduction(step1: Step1Result, rules: RuleLayerBundle) -> tuple[int, str]:
    if rules.blocked:
        return 14, "High risk: rule layer Fail"
    if step1.requirement in {
        AuthRequirement.UNABLE_TO_DETERMINE,
        AuthRequirement.MANUAL_VERIFICATION,
    }:
        return 14, "High risk: UnableToDetermine/ManualVerification"
    if (
        rules.overall_outcome == RuleLayerOutcome.WARNING
        or step1.requirement == AuthRequirement.CONDITIONAL
    ):
        return 5, "Medium risk: Warning/Conditional"
    return 0, "Low risk"


def decision_deduction(rules: RuleLayerBundle, step1: Step1Result) -> tuple[int, str]:
    if rules.blocked:
        return 20, "Decision tilt: propose Deny / not eligible"
    if (
        rules.overall_outcome == RuleLayerOutcome.WARNING
        or step1.requirement == AuthRequirement.CONDITIONAL
    ):
        return 10, "Decision tilt: Partial / Ambiguous"
    return 0, "Decision tilt: Approve path"


def score_assessment(
    *,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    missing_documents: list[str] | tuple[str, ...],
    near_sla_breach: bool = False,
) -> ScoreResult:
    r = readiness_from_docs(
        required_docs=step1.required_docs,
        missing_documents=missing_documents,
        rules=rules,
    )
    p = payer_rate(snapshot.payer_code)
    base = int(round(0.55 * r + 0.45 * p))

    d_risk, risk_note = risk_deduction(step1, rules)
    d_docs = 8 if missing_documents else 0
    d_decision, decision_note = decision_deduction(rules, step1)
    d_sla = 4 if near_sla_breach else 0

    final = _clamp(base - d_risk - d_docs - d_decision - d_sla, 5, 98)

    factors: list[str] = []
    factors.append(f"Readiness R={r}; payer rate P={p}; base={base}")
    if d_risk:
        factors.append(risk_note)
    if d_docs:
        factors.append(f"Missing docs (−{d_docs}): {', '.join(missing_documents)[:120]}")
    if d_decision:
        factors.append(decision_note)
    if d_sla:
        factors.append("SLA near-breach (−4)")
    # API Spec: at most three top factors in UI — keep ranked first 3
    top = tuple(factors[:3])

    return ScoreResult(
        readiness=r,
        payer_approval_rate=p,
        approval_likelihood=final,
        top_factors=top,
        deductions={
            "risk": d_risk,
            "docs": d_docs,
            "decision": d_decision,
            "sla": d_sla,
            "base": base,
        },
    )

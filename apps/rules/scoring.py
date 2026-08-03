"""Approval likelihood from rule results, documentation, and payer+CPT history."""

from __future__ import annotations

from dataclasses import asdict, dataclass

from django.db.models import Count, Q

from apps.claims.models import Claim, ClaimLine
from apps.rules.evaluation import RuleEvaluationResult

# Need at least this many peer claims before blending historical rate.
MIN_HISTORY_SAMPLES = 3


@dataclass
class ApprovalLikelihoodResult:
    score: float
    rules_component: float
    docs_component: float
    history_component: float | None
    history_sample_size: int
    history_used: bool
    breakdown: dict
    top_factors: list[str]

    def to_dict(self) -> dict:
        return asdict(self)


def _top_factors(
    evaluation: RuleEvaluationResult,
    *,
    hist_rate: float | None,
) -> list[str]:
    factors: list[str] = []
    for doc in evaluation.missing_documents[:3]:
        factors.append(f"missing_document:{doc}")
    for item in evaluation.failed:
        if len(factors) >= 3:
            break
        factors.append(f"failed_rule:{item.rule_code}:{item.action}")
    if len(factors) < 3 and evaluation.has_block_failure:
        factors.append("block_rule_failure")
    if len(factors) < 3 and hist_rate is not None and hist_rate < 0.5:
        factors.append(f"low_historical_approval:{hist_rate:.2f}")
    return factors[:3]


def _clamp(value: float, lo: float = 0.05, hi: float = 0.95) -> float:
    return max(lo, min(hi, value))


def _rules_component(evaluation: RuleEvaluationResult) -> float:
    """Map risk score / block failures to 0..1 (higher = more approvable)."""
    if not evaluation.evaluated:
        return 0.7
    if not evaluation.failed:
        return 0.95
    # Soften: risk 0 → 1.0, risk 16 → ~0.15
    raw = 1.0 / (1.0 + evaluation.total_risk_score / 8.0)
    if evaluation.has_block_failure:
        raw *= 0.65
    return _clamp(raw, 0.1, 0.95)


def _docs_component(evaluation: RuleEvaluationResult) -> float:
    missing = evaluation.missing_documents or []
    if not missing:
        return 1.0
    # Each missing named doc costs 0.18, floor 0.15
    return _clamp(1.0 - 0.18 * len(missing), 0.15, 1.0)


def historical_approval_rate(
    *,
    payer_id: int | None,
    cpt_codes: list[str],
    exclude_claim_id: int | None = None,
) -> tuple[float | None, int]:
    """
    Share of peer claims (same payer, overlapping CPT) that ended approved/settled.
    Returns (rate or None, sample_size).
    """
    if not payer_id or not cpt_codes:
        return None, 0

    peer_ids = (
        ClaimLine.objects.filter(claim__payer_id=payer_id, cpt_code__in=cpt_codes)
        .exclude(claim_id=exclude_claim_id)
        .values_list("claim_id", flat=True)
        .distinct()
    )
    qs = Claim.objects.filter(id__in=peer_ids).exclude(
        status__in=(
            Claim.Status.READY_FOR_ELIGIBILITY,
            Claim.Status.ELIGIBILITY_PENDING,
            Claim.Status.ELIGIBILITY_DONE,
            Claim.Status.ELIGIBILITY_FAILED,
            Claim.Status.READY_FOR_PREAUTH,
            Claim.Status.PREAUTH_PENDING,
            Claim.Status.PREAUTH_DONE,
            Claim.Status.PENDING_HUMAN_REVIEW,
            Claim.Status.UNDER_REVIEW,
        )
    )
    agg = qs.aggregate(
        total=Count("id"),
        approved=Count(
            "id",
            filter=Q(
                status__in=(
                    Claim.Status.APPROVED,
                    Claim.Status.RECONCILED,
                    Claim.Status.APPEAL_WON,
                )
            ),
        ),
        denied=Count(
            "id",
            filter=Q(
                status__in=(
                    Claim.Status.APPEAL_LOST,
                    Claim.Status.SUBMISSION_FAILED,
                )
            ),
        ),
    )
    decided = (agg["approved"] or 0) + (agg["denied"] or 0)
    if decided < MIN_HISTORY_SAMPLES:
        # Fall back to all terminal-ish peers if too few decided
        total = agg["total"] or 0
        if total < MIN_HISTORY_SAMPLES:
            return None, total
        # Weak signal: approved among non-early statuses
        rate = (agg["approved"] or 0) / total if total else None
        return rate, total

    rate = (agg["approved"] or 0) / decided
    return rate, decided


def compute_approval_likelihood(
    claim,
    evaluation: RuleEvaluationResult,
    *,
    cpt_codes: list[str] | None = None,
) -> ApprovalLikelihoodResult:
    """
    Combine:
      - rule outcomes (risk / BLOCK)
      - documentation completeness (named missing docs)
      - historical payer+CPT approval rate when enough samples exist
    """
    cpts = cpt_codes or [
        ln.cpt_code for ln in claim.lines.all() if getattr(ln, "cpt_code", None)
    ]
    rules_c = _rules_component(evaluation)
    docs_c = _docs_component(evaluation)
    hist_rate, hist_n = historical_approval_rate(
        payer_id=getattr(claim, "payer_id", None),
        cpt_codes=cpts,
        exclude_claim_id=getattr(claim, "pk", None),
    )

    if hist_rate is not None:
        score = 0.35 * rules_c + 0.35 * docs_c + 0.30 * hist_rate
        history_used = True
    else:
        score = 0.55 * rules_c + 0.45 * docs_c
        history_used = False

    score = _clamp(score)
    factors = _top_factors(evaluation, hist_rate=hist_rate)
    return ApprovalLikelihoodResult(
        score=round(score, 4),
        rules_component=round(rules_c, 4),
        docs_component=round(docs_c, 4),
        history_component=round(hist_rate, 4) if hist_rate is not None else None,
        history_sample_size=hist_n,
        history_used=history_used,
        breakdown={
            "weights": (
                {"rules": 0.35, "docs": 0.35, "history": 0.30}
                if history_used
                else {"rules": 0.55, "docs": 0.45, "history": 0.0}
            ),
            "missing_documents": list(evaluation.missing_documents),
            "total_risk_score": evaluation.total_risk_score,
            "has_block_failure": evaluation.has_block_failure,
            "failed_rule_ids": [i.rule_id for i in evaluation.failed],
        },
        top_factors=factors,
    )

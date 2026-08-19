"""
WP-52 — DHA / eClaimLink BRVR conformance engine.

Validates outbound XML against the imported register, filtered by transaction
type. DHA rows are never mutated; local overlays are labeled separately.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Iterable

from django.utils import timezone

from apps.claims.models import Tpa
from apps.common.enums import EclaimTransactionType, ScrubSeverity
from apps.integrations.edch.brvr.evaluators import EVALUATORS
from apps.integrations.edch.brvr.parsed import parse_claim_submission_xml
from apps.rules.models import BrvrRule


@dataclass(slots=True)
class BrvrFinding:
    ecl_vr_id: str
    object: str
    element: str
    message: str
    required_fix: str
    severity: str = ScrubSeverity.BLOCKER
    local: bool = False

    def as_dict(self) -> dict:
        return {
            "ecl_vr_id": self.ecl_vr_id,
            "object": self.object,
            "element": self.element,
            "message": self.message,
            "required_fix": self.required_fix,
            "severity": self.severity,
            "local": self.local,
        }


@dataclass(slots=True)
class BrvrResult:
    transaction_type: str
    passed: bool
    findings: list[BrvrFinding] = field(default_factory=list)

    @property
    def blockers(self) -> list[BrvrFinding]:
        return [f for f in self.findings if f.severity == ScrubSeverity.BLOCKER]

    def cited_rule_ids(self) -> list[str]:
        return [f.ecl_vr_id for f in self.findings]


def _tpa_codes() -> set[str]:
    return set(Tpa.objects.filter(active=True).values_list("tpa_code", flat=True))


def _rules_for(transaction_type: str) -> Iterable[BrvrRule]:
    for rule in BrvrRule.objects.all().order_by("ecl_vr_id"):
        txns = rule.transactions or []
        if txns and transaction_type not in txns:
            continue
        yield rule


def validate_xml(
    xml_bytes: bytes,
    *,
    transaction_type: str = EclaimTransactionType.CLAIM_SUBMISSION,
    today: date | None = None,
    tpa_codes: set[str] | None = None,
) -> BrvrResult:
    """
    Run applicable BRVR evaluators. A payload with zero blockers may proceed
    to WP-50 signing.
    """
    parsed = parse_claim_submission_xml(xml_bytes)
    ctx = {
        "today": today or timezone.localdate(),
        "tpa_codes": tpa_codes if tpa_codes is not None else _tpa_codes(),
        "transaction_type": transaction_type,
    }
    findings: list[BrvrFinding] = []
    seen: set[str] = set()
    for rule in _rules_for(transaction_type):
        evaluator = EVALUATORS.get(rule.ecl_vr_id)
        if evaluator is None:
            continue
        for raw in evaluator(parsed, ctx):
            key = (raw["ecl_vr_id"], raw["message"], raw.get("element"))
            if key in seen:
                continue
            seen.add(key)
            findings.append(
                BrvrFinding(
                    ecl_vr_id=raw["ecl_vr_id"],
                    object=raw.get("object") or rule.object,
                    element=raw.get("element") or rule.element,
                    message=raw["message"],
                    required_fix=raw.get("required_fix") or "",
                    severity=raw.get("severity") or ScrubSeverity.BLOCKER,
                    local=bool(rule.local),
                )
            )

    blockers = [f for f in findings if f.severity == ScrubSeverity.BLOCKER]
    return BrvrResult(
        transaction_type=transaction_type,
        passed=not blockers,
        findings=findings,
    )

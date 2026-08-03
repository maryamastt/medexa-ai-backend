"""
Stateless rule evaluation against a claim.

BLOCK  → predicates are requirements (fail if not satisfied).
FLAG/WARN → predicates are bad-state detectors (fail if state matches),
            except required_documents which always use requirement semantics.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Iterable

from apps.rules.models import Rule

SEVERITY_POINTS = {
    Rule.Severity.LOW: 1,
    Rule.Severity.MEDIUM: 2,
    Rule.Severity.HIGH: 4,
    Rule.Severity.CRITICAL: 8,
}

KNOWN_PREDICATES = frozenset(
    {
        "coverage_status_in",
        "requires_coverage",
        "required_documents",
        "requires_cpt",
        "cpt_in",
        "requires_icd",
        "has_icd",
    }
)


@dataclass
class ClaimContext:
    coverage_present: bool
    coverage_status: str | None
    cpt_codes: list[str]
    icd_codes: list[str]
    document_tokens: list[str]  # lowercased kind + title for matching

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class RuleEvalItem:
    rule_id: int
    rule_code: str
    rule_type: str
    source: str
    action: str
    severity: str
    passed: bool
    message: str
    evidence: dict = field(default_factory=dict)
    skipped_predicates: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)

    @property
    def result_label(self) -> str:
        return "PASS" if self.passed else "FAIL"


@dataclass
class RuleEvaluationResult:
    evaluated: list[RuleEvalItem]
    failed: list[RuleEvalItem]
    total_risk_score: int
    has_block_failure: bool
    missing_documents: list[str]
    context: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "evaluated": [i.to_dict() for i in self.evaluated],
            "failed": [i.to_dict() for i in self.failed],
            "total_risk_score": self.total_risk_score,
            "has_block_failure": self.has_block_failure,
            "missing_documents": self.missing_documents,
            "by_layer": evaluation_by_layer(self),
            "context": self.context,
        }


def build_claim_context(claim) -> ClaimContext:
    coverage = getattr(claim, "coverage", None)
    cpt_codes: list[str] = []
    icd_codes: list[str] = []
    for line in claim.lines.all():
        if line.cpt_code:
            cpt_codes.append(line.cpt_code)
        for code in line.icd_codes or []:
            if code and code not in icd_codes:
                icd_codes.append(code)

    tokens: list[str] = []
    docs = getattr(claim, "documents", None)
    if docs is not None:
        for doc in docs.all():
            if doc.kind:
                tokens.append(str(doc.kind).strip().lower())
            if doc.title:
                tokens.append(str(doc.title).strip().lower())

    return ClaimContext(
        coverage_present=coverage is not None,
        coverage_status=getattr(coverage, "status", None) if coverage else None,
        cpt_codes=cpt_codes,
        icd_codes=icd_codes,
        document_tokens=tokens,
    )


def _as_str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple, set)):
        return [str(v) for v in value if v is not None and str(v) != ""]
    return [str(value)]


def _doc_present(ctx: ClaimContext, required: str) -> bool:
    needle = required.strip().lower()
    if not needle:
        return True
    return any(needle == t or needle in t for t in ctx.document_tokens)


def _eval_predicates(
    condition: dict,
    ctx: ClaimContext,
    *,
    requirement_mode: bool,
) -> tuple[bool, dict, list[str], str]:
    """
    Returns (signal, evidence, skipped, message).

    requirement_mode=True  → signal True means all requirements satisfied
    requirement_mode=False → signal True means bad-state matched
    """
    if not condition:
        if requirement_mode:
            return True, {}, [], "No predicates; requirement vacuously satisfied."
        return False, {}, [], "No predicates; bad-state not matched."

    evidence: dict = {}
    skipped: list[str] = []
    messages: list[str] = []
    req_checks: list[bool] = []
    bad_checks: list[bool] = []

    for key, raw in condition.items():
        if key not in KNOWN_PREDICATES:
            skipped.append(key)
            continue

        if key == "requires_coverage":
            needed = bool(raw)
            ok = (not needed) or ctx.coverage_present
            req_checks.append(ok)
            evidence["coverage_present"] = ctx.coverage_present
            if not ok:
                messages.append("Coverage is required but missing.")
            if not requirement_mode:
                bad_checks.append(not ok)

        elif key == "coverage_status_in":
            allowed = [s.lower() for s in _as_str_list(raw)]
            status = (ctx.coverage_status or "").lower()
            evidence["coverage_status"] = ctx.coverage_status
            evidence["coverage_status_in"] = allowed
            if requirement_mode:
                ok = ctx.coverage_present and status in allowed
                req_checks.append(ok)
                if not ok:
                    messages.append(
                        f"Coverage status {ctx.coverage_status!r} not in {allowed}."
                    )
            else:
                matched = ctx.coverage_present and status in allowed
                bad_checks.append(matched)
                if matched:
                    messages.append(
                        f"Coverage status {ctx.coverage_status!r} matches bad-state list."
                    )

        elif key == "required_documents":
            required = _as_str_list(raw)
            missing = [r for r in required if not _doc_present(ctx, r)]
            evidence["required_documents"] = required
            evidence["missing_documents"] = missing
            ok = len(missing) == 0
            req_checks.append(ok)
            if not ok:
                messages.append(f"Missing documents: {missing}.")
            if not requirement_mode:
                bad_checks.append(not ok)

        elif key in ("requires_cpt", "cpt_in"):
            needed = _as_str_list(raw)
            evidence["cpt_codes"] = list(ctx.cpt_codes)
            evidence["requires_cpt"] = needed
            if raw is True or raw == 1:
                ok = len(ctx.cpt_codes) > 0
                req_checks.append(ok)
                if not ok:
                    messages.append("Claim has no CPT codes.")
                if not requirement_mode:
                    bad_checks.append(not ok)
            elif needed:
                present = set(ctx.cpt_codes)
                missing_cpt = [c for c in needed if c not in present]
                ok = len(missing_cpt) == 0
                evidence["missing_cpt"] = missing_cpt
                req_checks.append(ok)
                if not ok:
                    messages.append(f"Missing CPT codes: {missing_cpt}.")
                if not requirement_mode:
                    bad_checks.append(not ok)

        elif key in ("requires_icd", "has_icd"):
            if raw is True or raw == 1 or raw == "true":
                ok = len(ctx.icd_codes) > 0
            else:
                needed = _as_str_list(raw)
                present = set(ctx.icd_codes)
                ok = (
                    all(c in present for c in needed)
                    if needed
                    else len(ctx.icd_codes) > 0
                )
            evidence["icd_codes"] = list(ctx.icd_codes)
            req_checks.append(ok)
            if not ok:
                messages.append("ICD requirement not met.")
            if not requirement_mode:
                bad_checks.append(not ok)

    if requirement_mode:
        if not req_checks:
            return True, evidence, skipped, "No known predicates evaluated."
        satisfied = all(req_checks)
        msg = (
            " ".join(messages)
            if messages
            else ("Requirements satisfied." if satisfied else "Requirements failed.")
        )
        return satisfied, evidence, skipped, msg

    if bad_checks:
        bad = any(bad_checks)
    elif req_checks:
        bad = not all(req_checks)
    else:
        bad = False
    msg = (
        " ".join(messages)
        if messages
        else ("Bad-state matched." if bad else "Bad-state not matched.")
    )
    return bad, evidence, skipped, msg


def _rule_applicable(rule: Rule, ctx: ClaimContext) -> bool:
    if rule.code:
        return rule.code in ctx.cpt_codes
    return True


def evaluate_rules(claim, rules: Iterable[Rule]) -> RuleEvaluationResult:
    """Evaluate rules against a claim. Does not write to the database."""
    ctx = build_claim_context(claim)
    evaluated: list[RuleEvalItem] = []

    for rule in rules:
        if not _rule_applicable(rule, ctx):
            continue

        condition = rule.condition_json or {}
        requirement_mode = rule.action == Rule.Action.BLOCK
        signal, evidence, skipped, message = _eval_predicates(
            condition, ctx, requirement_mode=requirement_mode
        )
        passed = signal if requirement_mode else (not signal)

        evaluated.append(
            RuleEvalItem(
                rule_id=rule.pk,
                rule_code=rule.rule_code,
                rule_type=rule.rule_type,
                source=rule.source,
                action=rule.action,
                severity=rule.severity,
                passed=passed,
                message=message,
                evidence=evidence,
                skipped_predicates=skipped,
            )
        )

    failed = [i for i in evaluated if not i.passed]
    score = sum(SEVERITY_POINTS.get(i.severity, 2) for i in failed)
    missing_docs: list[str] = []
    for item in failed:
        for d in item.evidence.get("missing_documents") or []:
            if d not in missing_docs:
                missing_docs.append(d)

    return RuleEvaluationResult(
        evaluated=evaluated,
        failed=failed,
        total_risk_score=score,
        has_block_failure=any(i.action == Rule.Action.BLOCK for i in failed),
        missing_documents=missing_docs,
        context=ctx.to_dict(),
    )


def evaluation_by_layer(evaluation: RuleEvaluationResult) -> dict[str, list[dict]]:
    """
    Group rule PASS/FAIL by product layers.
    MEDEXA includes learned rules (source=divergence); REGULATORY is separate.
    """
    layers = {
        Rule.RuleType.MEDEXA: [],
        Rule.RuleType.REGULATORY: [],
    }
    for item in evaluation.evaluated:
        bucket = layers.get(item.rule_type)
        if bucket is None:
            bucket = layers.setdefault(item.rule_type, [])
        bucket.append(
            {
                "rule_id": item.rule_id,
                "rule_code": item.rule_code,
                "source": item.source,
                "result": item.result_label,
                "action": item.action,
                "severity": item.severity,
                "message": item.message,
            }
        )
    return layers

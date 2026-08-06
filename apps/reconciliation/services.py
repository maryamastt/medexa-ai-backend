"""
Reconciliation agent: ingest ERA → match claim → compare CPT lines →
infer reasons from denial codes + REGULATORY/payer rules → decide →
post payment / flag variance. Never imports apps.denials.
"""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from typing import Any

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.agents.llm import complete as groq_complete, groq_configured
from apps.agents.models import Agent, AgentDecision, AgentRun, Divergence, HumanReview
from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimLine, InboxItem, Payer
from apps.claims.services.status import claim_status_service
from apps.preauth.services import upsert_inbox_item
from apps.reconciliation.models import (
    DenialHandoff,
    LedgerEntry,
    ReconciliationReview,
    Remittance,
    RemittanceLine,
)
from apps.reconciliation.scoring import family_for_line, historical_contractual_rate, short_pay_pct
from apps.rules.citations import persist_rule_citations
from apps.rules.evaluation import RuleEvalItem, RuleEvaluationResult, evaluate_rules
from apps.rules.models import Rule, RuleCitation
from apps.rules.services import rules_for_step

_RECON_LLM_DECISIONS = frozenset(
    {
        AgentDecision.Decision.FULL_PAYMENT,
        AgentDecision.Decision.CONTRACTUAL_WRITE_OFF,
        AgentDecision.Decision.PARTIAL_PAYMENT,
        AgentDecision.Decision.DENIED_LINE,
        AgentDecision.Decision.NEEDS_REVIEW,
        AgentDecision.Decision.UNMATCHED,
    }
)

_RECON_SYSTEM_PROMPT = """You are the Medexa Reconciliation Agent (test). Decide remittance vs claim from the user JSON only. Do not invent amounts or codes.

INPUT: claim_number, payer, remittance_number, payment_status, line_cpts, lines[] (cpt, billed, paid, variance, denial_code, adjustment_reason, inferred_reason, line_status), rules_dossier[] (payer/REGULATORY recon rules for those CPTs, with evaluated passed/evidence when available), deterministic_hint.

DECIDE: Research rules_dossier for each line CPT (cpt_scope match or blank). REGULATORY first; payer MEDEXA additive. Then classify.
- full_payment | contractual_write_off | partial_payment | denied_line | needs_review | unmatched
Tolerance |variance|≤0.01 = zero. Ambiguous/unknown codes or rule conflict → needs_review.

OUTPUT: JSON only, no markdown:
{"decision":"<one of above>","confidence":<0-1>,"reasoning":"<cite amounts/codes and rule_code(s)>","recommended_action":"<short step>"}
Do not copy any hint confidence. Clear full_payment with non-blocking rules → confidence 0.95–1.0.
"""



def _dec(value) -> Decimal:
    if value is None or value == "":
        return Decimal("0")
    return Decimal(str(value))


def _money_status(billed: Decimal, paid: Decimal) -> str:
    if paid > billed:
        return RemittanceLine.LineStatus.OVERPAID
    if paid == billed and billed > 0:
        return RemittanceLine.LineStatus.MATCHED
    if paid == 0 and billed > 0:
        return RemittanceLine.LineStatus.DENIED
    if 0 < paid < billed:
        return RemittanceLine.LineStatus.UNDERPAID
    return RemittanceLine.LineStatus.OPEN


@transaction.atomic
def ingest_remittance(
    payload: dict[str, Any],
    *,
    organization=None,
) -> Remittance:
    """Create Remittance + lines from mock/live ERA JSON."""
    payer_code = (payload.get("payer_code") or "").strip().upper()
    payer = Payer.objects.filter(code=payer_code).first()
    if payer is None:
        raise ValueError(f"Unknown payer_code={payer_code!r}")

    claim_ref = (payload.get("claim_ref") or "").strip()
    remittance_number = (payload.get("remittance_number") or "").strip()
    if not remittance_number:
        raise ValueError("remittance_number is required")

    paid_at = payload.get("paid_at")
    if isinstance(paid_at, str) and paid_at:
        paid_at = date.fromisoformat(paid_at)

    claim = None
    org = organization
    if claim_ref:
        claim = Claim.objects.select_related("organization", "payer").filter(
            claim_number=claim_ref
        ).first()
        if claim is not None:
            org = claim.organization
            if claim.payer_id and claim.payer_id != payer.id:
                # Prefer claim's payer if codes disagree — still ingest for review.
                pass

    if org is None:
        raise ValueError("organization required when claim_ref does not match a claim")

    remittance, _ = Remittance.objects.update_or_create(
        remittance_number=remittance_number,
        defaults={
            "organization": org,
            "payer": payer,
            "claim": claim,
            "claim_ref": claim_ref,
            "status": Remittance.Status.MATCHED if claim else Remittance.Status.UNMATCHED,
            "currency": payload.get("currency") or "AED",
            "paid_at": paid_at,
            "notes": payload.get("notes") or "",
        },
    )
    remittance.lines.all().delete()
    billed_total = Decimal("0")
    paid_total = Decimal("0")
    for i, row in enumerate(payload.get("lines") or [], start=1):
        billed = _dec(row.get("billed_amount"))
        paid = _dec(row.get("paid_amount"))
        RemittanceLine.objects.create(
            remittance=remittance,
            line_number=i,
            cpt_code=(row.get("cpt_code") or "").strip(),
            billed_amount=billed,
            paid_amount=paid,
            variance=billed - paid,
            denial_code=(row.get("denial_code") or "").strip(),
            adjustment_reason=(row.get("adjustment_reason") or "").strip(),
            line_status=RemittanceLine.LineStatus.OPEN,
        )
        billed_total += billed
        paid_total += paid

    remittance.billed_amount = billed_total
    remittance.paid_amount = paid_total
    remittance.variance_amount = billed_total - paid_total
    remittance.save(
        update_fields=[
            "billed_amount",
            "paid_amount",
            "variance_amount",
            "updated_at",
        ]
    )
    log_event(
        action="reconciliation.ingest",
        entity_type="Remittance",
        entity_id=str(remittance.id),
        organization=org,
        actor_type="agent",
        claim_id=claim_ref,
        payload={"remittance_number": remittance_number, "lines": remittance.lines.count()},
    )
    return remittance


def _inbox_unmatched(remittance: Remittance):
    """Surface unmatched remittance on org inbox (claim may be null)."""
    InboxItem.objects.create(
        organization=remittance.organization,
        item_type=InboxItem.ItemType.CLAIM,
        title=f"Unmatched remittance {remittance.remittance_number}",
        subtitle=f"claim_ref={remittance.claim_ref or '—'}",
        payer=remittance.payer,
        claim=None,
        agent_recommendation=AgentDecision.Decision.UNMATCHED,
        priority=InboxItem.Priority.HIGH,
        status=InboxItem.Status.OPEN,
        tab_key="reconciliation",
    )


def match_remittance(remittance: Remittance) -> Remittance:
    """Resolve claim_ref → Claim; leave UNMATCHED if not found."""
    if remittance.claim_id:
        if remittance.status == Remittance.Status.UNMATCHED:
            remittance.status = Remittance.Status.MATCHED
            remittance.save(update_fields=["status", "updated_at"])
        return remittance

    claim = None
    if remittance.claim_ref:
        claim = Claim.objects.filter(claim_number=remittance.claim_ref).first()
    if claim is None:
        remittance.status = Remittance.Status.UNMATCHED
        remittance.save(update_fields=["status", "updated_at"])
        _inbox_unmatched(remittance)
        return remittance

    remittance.claim = claim
    remittance.organization_id = claim.organization_id
    remittance.status = Remittance.Status.MATCHED
    remittance.save(update_fields=["claim", "organization", "status", "updated_at"])
    return remittance


def compare_lines(remittance: Remittance) -> list[RemittanceLine]:
    """Align remittance CPT lines to claim lines; update money + line_status."""
    claim = remittance.claim
    if claim is None:
        return list(remittance.lines.all())

    claim_lines = {ln.cpt_code: ln for ln in claim.lines.all() if ln.cpt_code}
    updated: list[RemittanceLine] = []
    for rline in remittance.lines.all():
        cl = claim_lines.get(rline.cpt_code)
        rline.claim_line = cl
        rline.variance = rline.billed_amount - rline.paid_amount
        rline.line_status = (
            RemittanceLine.LineStatus.UNMATCHED
            if cl is None
            else _money_status(rline.billed_amount, rline.paid_amount)
        )
        if cl is not None:
            cl.paid_amount = rline.paid_amount
            cl.variance = cl.billed_amount - cl.paid_amount
            cl.denial_code = rline.denial_code or cl.denial_code
            if rline.line_status == RemittanceLine.LineStatus.MATCHED:
                cl.line_status = ClaimLine.LineStatus.MATCHED
            elif rline.line_status == RemittanceLine.LineStatus.UNDERPAID:
                cl.line_status = ClaimLine.LineStatus.UNDERPAID
            elif rline.line_status == RemittanceLine.LineStatus.DENIED:
                cl.line_status = ClaimLine.LineStatus.UNMATCHED
            cl.save(
                update_fields=[
                    "paid_amount",
                    "variance",
                    "denial_code",
                    "line_status",
                    "updated_at",
                ]
            )
        rline.save(
            update_fields=[
                "claim_line",
                "variance",
                "line_status",
                "updated_at",
            ]
        )
        updated.append(rline)

    if remittance.variance_amount < 0:
        remittance.status = Remittance.Status.OVERPAID
    elif remittance.variance_amount > 0:
        remittance.status = Remittance.Status.SHORT_PAID
    else:
        remittance.status = Remittance.Status.MATCHED
    remittance.save(update_fields=["status", "updated_at"])
    return updated


def infer_line_reasons(remittance: Remittance) -> list[RemittanceLine]:
    """Map denial_code / adjustment_reason + money status → inferred_reason."""
    lines = list(remittance.lines.all())
    for rline in lines:
        if rline.line_status == RemittanceLine.LineStatus.UNMATCHED:
            rline.inferred_reason = RemittanceLine.InferredReason.UNMATCHED_LINE
        elif rline.line_status == RemittanceLine.LineStatus.MATCHED:
            rline.inferred_reason = RemittanceLine.InferredReason.FULL_PAYMENT
        elif rline.line_status == RemittanceLine.LineStatus.OVERPAID:
            rline.inferred_reason = RemittanceLine.InferredReason.AMBIGUOUS
        else:
            family = family_for_line(
                denial_code=rline.denial_code,
                adjustment_reason=rline.adjustment_reason,
            )
            if family:
                rline.inferred_reason = family
            else:
                rline.inferred_reason = RemittanceLine.InferredReason.AMBIGUOUS
        rline.save(update_fields=["inferred_reason", "updated_at"])
    return lines


def _evaluate_recon_rules(claim: Claim, remittance: Remittance) -> RuleEvaluationResult:
    """
    Run shared evaluate_rules for claim-level predicates, then overlay
    remittance-line aware checks from condition_json keys:
      denial_code_in, requires_denial_code_on_zero_pay, max_short_pay_pct,
      inferred_reason_in, adjustment_reason_in
    """
    rules = list(rules_for_step(Rule.WorkflowStep.RECONCILIATION, payer=claim.payer))
    base = evaluate_rules(claim, rules)

    # Rebuild evaluated list with line-aware overlays for rules that target CPTs
    extra: list[RuleEvalItem] = []
    seen = {i.rule_id for i in base.evaluated}
    lines = list(remittance.lines.all())

    for rule in rules:
        if rule.pk in seen and not (rule.condition_json or {}):
            continue
        cond = rule.condition_json or {}
        recon_keys = {
            "denial_code_in",
            "requires_denial_code_on_zero_pay",
            "max_short_pay_pct",
            "inferred_reason_in",
            "adjustment_reason_in",
        }
        if not recon_keys.intersection(cond.keys()):
            continue

        applicable = [
            ln
            for ln in lines
            if not rule.code or ln.cpt_code == rule.code
        ]
        if rule.code and not applicable:
            continue

        passed = True
        messages: list[str] = []
        evidence: dict = {}

        if cond.get("requires_denial_code_on_zero_pay"):
            bad = [
                ln.cpt_code
                for ln in (applicable or lines)
                if ln.paid_amount == 0
                and ln.billed_amount > 0
                and not ln.denial_code
            ]
            evidence["zero_pay_missing_code"] = bad
            if bad:
                passed = False
                messages.append(f"Zero-pay lines missing denial_code: {bad}")

        if "denial_code_in" in cond:
            allowed = {str(c).upper() for c in (cond["denial_code_in"] or [])}
            codes = {
                (ln.denial_code or "").upper()
                for ln in (applicable or lines)
                if ln.denial_code
            }
            evidence["denial_codes"] = list(codes)
            evidence["denial_code_in"] = list(allowed)
            # Requirement: if any short/zero line has a code, it should be in allowed
            # for FLAG rules we treat "code in allowed" as bad-state for FLAG... 
            # For BLOCK/FLAG in recon seed we use requirement_mode for BLOCK.
            if rule.action == Rule.Action.BLOCK:
                # all non-empty codes on applicable lines must be in allowed
                if codes and not codes.issubset(allowed):
                    passed = False
                    messages.append(f"Denial codes {codes} not in {allowed}")
            else:
                # FLAG: fire (fail) when a short-pay line carries a code in the list
                hit = codes.intersection(allowed)
                if hit and any(
                    ln.line_status
                    in (
                        RemittanceLine.LineStatus.UNDERPAID,
                        RemittanceLine.LineStatus.DENIED,
                    )
                    for ln in (applicable or lines)
                ):
                    # For contractual FLAG rules we want PASS when code matches
                    # contractual family — invert: matching contractual code = pass
                    if cond.get("treat_match_as_pass"):
                        passed = True
                    else:
                        passed = bool(hit)  # will refine below
                if cond.get("treat_match_as_pass"):
                    short = [
                        ln
                        for ln in (applicable or lines)
                        if ln.line_status
                        in (
                            RemittanceLine.LineStatus.UNDERPAID,
                            RemittanceLine.LineStatus.DENIED,
                        )
                    ]
                    if short:
                        short_codes = {
                            (ln.denial_code or "").upper() for ln in short if ln.denial_code
                        }
                        passed = bool(short_codes) and short_codes.issubset(allowed)
                        if not passed:
                            messages.append(
                                "Short-pay denial codes not in contractual set."
                            )

        if "inferred_reason_in" in cond:
            wanted = set(cond["inferred_reason_in"] or [])
            reasons = {ln.inferred_reason for ln in (applicable or lines) if ln.inferred_reason}
            evidence["inferred_reasons"] = list(reasons)
            if cond.get("treat_match_as_pass"):
                if any(
                    ln.line_status
                    in (
                        RemittanceLine.LineStatus.UNDERPAID,
                        RemittanceLine.LineStatus.DENIED,
                    )
                    for ln in (applicable or lines)
                ):
                    passed = bool(reasons.intersection(wanted))
                    if not passed:
                        messages.append(f"Inferred reason not in {wanted}")
            elif reasons.intersection(wanted) and rule.action != Rule.Action.BLOCK:
                pass

        if "max_short_pay_pct" in cond:
            cap = float(cond["max_short_pay_pct"])
            for ln in applicable or lines:
                pct = short_pay_pct(ln.billed_amount, ln.paid_amount)
                if pct is not None and pct > cap and ln.paid_amount > 0:
                    passed = False
                    messages.append(
                        f"CPT {ln.cpt_code} short-pay {pct:.0%} exceeds {cap:.0%}"
                    )
                    evidence.setdefault("over_cap", []).append(ln.cpt_code)

        # Replace or append citation item
        item = RuleEvalItem(
            rule_id=rule.pk,
            rule_code=rule.rule_code,
            rule_type=rule.rule_type,
            source=rule.source,
            action=rule.action,
            severity=rule.severity,
            passed=passed,
            message=" ".join(messages) or ("Requirements satisfied." if passed else "Failed."),
            evidence=evidence,
        )
        # Drop base item for same rule if present
        base.evaluated = [i for i in base.evaluated if i.rule_id != rule.pk]
        extra.append(item)

    evaluated = list(base.evaluated) + extra
    failed = [i for i in evaluated if not i.passed]
    from apps.rules.evaluation import SEVERITY_POINTS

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
        context=base.context,
    )


def _aggregate_decision(
    remittance: Remittance,
    lines: list[RemittanceLine],
    evaluation: RuleEvaluationResult,
) -> tuple[str, str, float, list[str], str]:
    """
    Returns (decision, recommended_action, confidence, risk_flags, explanation).
    """
    flags: list[str] = []
    reasons = {ln.inferred_reason for ln in lines}

    if remittance.status == Remittance.Status.UNMATCHED or remittance.claim_id is None:
        return (
            AgentDecision.Decision.UNMATCHED,
            "Resolve claim_ref and re-run",
            0.95,
            ["unmatched_remittance"],
            "Remittance claim_ref did not match any claim.",
        )

    if any(ln.inferred_reason == RemittanceLine.InferredReason.AMBIGUOUS for ln in lines):
        flags.append("insufficient_rule_evidence")
        return (
            AgentDecision.Decision.NEEDS_REVIEW,
            "Human review — ambiguous denial code / no supporting rule",
            0.4,
            flags,
            "One or more lines lack a mapped denial code or supporting REGULATORY/payer rule.",
        )

    if evaluation.has_block_failure:
        flags.append("recon_block_rule")
        return (
            AgentDecision.Decision.NEEDS_REVIEW,
            "Human review — BLOCK rule failed",
            0.55,
            flags,
            "Reconciliation BLOCK rule(s) failed: "
            + ", ".join(i.rule_code for i in evaluation.failed if i.action == Rule.Action.BLOCK),
        )

    all_full = all(
        ln.inferred_reason == RemittanceLine.InferredReason.FULL_PAYMENT
        for ln in lines
        if ln.line_status != RemittanceLine.LineStatus.UNMATCHED
    ) and lines and not any(
        ln.line_status == RemittanceLine.LineStatus.UNMATCHED for ln in lines
    )
    if all_full and remittance.variance_amount == 0:
        return (
            AgentDecision.Decision.FULL_PAYMENT,
            "Post payment to ledger",
            0.97,
            [],
            "All remittance lines paid in full; no denial codes.",
        )

    if RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF in reasons and not (
        reasons
        & {
            RemittanceLine.InferredReason.GENUINE_UNDERPAYMENT,
            RemittanceLine.InferredReason.PAYER_ERROR,
            RemittanceLine.InferredReason.DENIED,
            RemittanceLine.InferredReason.AMBIGUOUS,
        }
    ):
        # Blend historical rate when available
        conf = 0.8
        sample_ln = next(
            (
                ln
                for ln in lines
                if ln.inferred_reason
                == RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF
            ),
            None,
        )
        if sample_ln and remittance.payer_id:
            rate, n = historical_contractual_rate(
                payer_id=remittance.payer_id,
                cpt_code=sample_ln.cpt_code,
                denial_code=sample_ln.denial_code,
            )
            if rate is not None:
                conf = 0.5 * 0.8 + 0.5 * rate
                flags.append(f"history_contractual:{rate:.2f}:n={n}")
        return (
            AgentDecision.Decision.CONTRACTUAL_WRITE_OFF,
            "Confirm contractual write-off then post to ledger",
            round(conf, 4),
            flags,
            "Short-pay/denial codes map to contractual write-off under REGULATORY/payer rules.",
        )

    if RemittanceLine.InferredReason.DENIED in reasons:
        return (
            AgentDecision.Decision.DENIED_LINE,
            "Flag variance for denial handoff",
            0.85,
            flags + ["denied_line"],
            "One or more lines paid zero with a denial code — route for appeal review.",
        )

    if reasons & {
        RemittanceLine.InferredReason.GENUINE_UNDERPAYMENT,
        RemittanceLine.InferredReason.PAYER_ERROR,
    }:
        return (
            AgentDecision.Decision.PARTIAL_PAYMENT,
            "Flag variance (underpayment or payer error)",
            0.82,
            flags + ["appealable_variance"],
            "Partial payment inferred as genuine underpayment or payer error.",
        )

    flags.append("insufficient_rule_evidence")
    return (
        AgentDecision.Decision.NEEDS_REVIEW,
        "Human review — could not classify variance",
        0.45,
        flags,
        "Mixed or unsupported line outcomes; reviewer must classify.",
    )


def _rule_dossier_row(rule: Rule, *, evaluated_item: RuleEvalItem | None = None) -> dict:
    cond = rule.condition_json or {}
    if isinstance(cond, dict) and len(json.dumps(cond)) > 800:
        cond = {k: cond[k] for k in list(cond)[:12]}
    row = {
        "rule_code": rule.rule_code,
        "name": rule.name,
        "cpt_scope": rule.code or "",
        "rule_type": rule.rule_type,
        "source": rule.source,
        "action": rule.action,
        "severity": rule.severity,
        "payer_code": rule.payer.code if rule.payer_id else None,
        "condition_json": cond,
    }
    if evaluated_item is not None:
        row.update(
            {
                "passed": evaluated_item.passed,
                "result": evaluated_item.result_label,
                "message": evaluated_item.message,
                "evidence": evaluated_item.evidence,
            }
        )
    return row


def _build_rules_dossier(
    payer,
    cpt_codes: set[str],
    evaluation: RuleEvaluationResult,
) -> list[dict]:
    """CPT-scoped recon rules (payer + REGULATORY), merged with eval status."""
    cpts = {c.strip() for c in cpt_codes if c and str(c).strip()}
    qs = rules_for_step(Rule.WorkflowStep.RECONCILIATION, payer=payer)
    if cpts:
        qs = qs.filter(Q(code__in=cpts) | Q(code__isnull=True) | Q(code=""))
    by_id = {i.rule_id: i for i in evaluation.evaluated}
    return [
        _rule_dossier_row(rule, evaluated_item=by_id.get(rule.pk))
        for rule in qs.select_related("payer").order_by("rule_type", "rule_code")[:40]
    ]


def _build_recon_user_prompt(
    remittance: Remittance,
    lines: list[RemittanceLine],
    evaluation: RuleEvaluationResult,
    *,
    deterministic_hint: str,
) -> str:
    claim = remittance.claim
    payer_code = remittance.payer.code if remittance.payer_id else ""
    line_rows = []
    cpt_codes: set[str] = set()
    for ln in lines:
        if ln.cpt_code:
            cpt_codes.add(ln.cpt_code)
        line_rows.append(
            {
                "cpt": ln.cpt_code,
                "billed": str(ln.billed_amount),
                "paid": str(ln.paid_amount),
                "variance": str(ln.variance),
                "denial_code": ln.denial_code,
                "adjustment_reason": ln.adjustment_reason,
                "inferred_reason": ln.inferred_reason,
                "line_status": ln.line_status,
            }
        )
    payer = remittance.payer or (claim.payer if claim else None)
    return json.dumps(
        {
            "claim_number": claim.claim_number if claim else remittance.claim_ref,
            "payer": payer_code,
            "remittance_number": remittance.remittance_number,
            "payment_status": remittance.status,
            "line_cpts": sorted(cpt_codes),
            "lines": line_rows,
            "rules_dossier": _build_rules_dossier(payer, cpt_codes, evaluation),
            "deterministic_hint": deterministic_hint,
        },
        indent=2,
    )


def _apply_recon_hard_gates(
    *,
    decision_value: str,
    recommended: str,
    confidence: float,
    flags: list[str],
    explanation: str,
    lines: list[RemittanceLine],
    evaluation: RuleEvaluationResult,
) -> tuple[str, str, float, list[str], str]:
    """Force needs_review when evidence is weak regardless of LLM label."""
    if any(ln.inferred_reason == RemittanceLine.InferredReason.AMBIGUOUS for ln in lines):
        flags = list(dict.fromkeys([*flags, "insufficient_rule_evidence", "hard_gate"]))
        return (
            AgentDecision.Decision.NEEDS_REVIEW,
            "Human review — ambiguous denial code / no supporting rule",
            min(confidence, 0.4),
            flags,
            explanation
            if "ambiguous" in explanation.lower()
            else "Hard gate: ambiguous line(s); " + explanation,
        )
    if evaluation.has_block_failure:
        flags = list(dict.fromkeys([*flags, "recon_block_rule", "hard_gate"]))
        return (
            AgentDecision.Decision.NEEDS_REVIEW,
            "Human review — BLOCK rule failed",
            min(confidence, 0.55),
            flags,
            "Hard gate: BLOCK rule(s) failed: "
            + ", ".join(
                i.rule_code for i in evaluation.failed if i.action == Rule.Action.BLOCK
            ),
        )
    return decision_value, recommended, confidence, flags, explanation


def _decide_with_optional_groq(
    *,
    run: AgentRun,
    remittance: Remittance,
    lines: list[RemittanceLine],
    evaluation: RuleEvaluationResult,
) -> tuple[str, str, float, list[str], str]:
    """
    Deterministic aggregate first; if Groq configured, ask LLM and prefer its
    allowlisted decision (hard-gated after LLM). Persist llm_* on the run.
    """
    decision_value, recommended, confidence, flags, explanation = _aggregate_decision(
        remittance, lines, evaluation
    )

    if not groq_configured():
        return decision_value, recommended, confidence, flags, explanation

    user_prompt = _build_recon_user_prompt(
        remittance,
        lines,
        evaluation,
        deterministic_hint=decision_value,
    )
    model = settings.GROQ_MODEL or "llama-3.3-70b-versatile"
    run.llm_prompt_used = f"model={model}\nUSER:\n{user_prompt}"
    try:
        raw = groq_complete(system=_RECON_SYSTEM_PROMPT, user=user_prompt)
        run.llm_response_raw = raw
        parsed = json.loads(raw)
        llm_decision = str(parsed.get("decision") or "").strip()
        if llm_decision not in _RECON_LLM_DECISIONS:
            raise ValueError(f"decision not allowlisted: {llm_decision!r}")
        llm_conf = max(0.0, min(1.0, float(parsed.get("confidence", confidence))))
        llm_reason = str(parsed.get("reasoning") or explanation).strip() or explanation
        llm_action = (
            str(parsed.get("recommended_action") or recommended).strip() or recommended
        )
        decision_value, recommended, confidence, flags, explanation = (
            llm_decision,
            llm_action,
            llm_conf,
            list(dict.fromkeys([*flags, "groq_llm"])),
            llm_reason,
        )
    except Exception as exc:
        run.llm_response_raw = (run.llm_response_raw or "") + f"\n[error] {exc}"
        run.error_message = str(exc)[:2000]
        flags = list(dict.fromkeys([*flags, "groq_fallback"]))

    run.save(
        update_fields=[
            "llm_prompt_used",
            "llm_response_raw",
            "error_message",
            "updated_at",
        ]
    )
    return _apply_recon_hard_gates(
        decision_value=decision_value,
        recommended=recommended,
        confidence=confidence,
        flags=flags,
        explanation=explanation,
        lines=lines,
        evaluation=evaluation,
    )


@transaction.atomic
def run_reconciliation(
    *,
    claim: Claim | None = None,
    remittance: Remittance | None = None,
    payload: dict | None = None,
    actor=None,
) -> dict[str, Any]:
    """
    Full agent loop. Provide either an existing remittance, or ERA payload
    (optionally scoped to claim).
    """
    if remittance is None:
        if not payload:
            raise ValueError("payload or remittance required")
        if claim is not None and not payload.get("claim_ref"):
            payload = {**payload, "claim_ref": claim.claim_number}
        remittance = ingest_remittance(
            payload, organization=claim.organization if claim else None
        )

    remittance = match_remittance(remittance)
    if remittance.status == Remittance.Status.UNMATCHED or remittance.claim_id is None:
        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.RECONCILIATION,
            defaults={"name": "Reconciliation Agent", "version": "1.0.0"},
        )
        # AgentRun requires a claim FK — skip run row for pure unmatched; audit only
        log_event(
            action="reconciliation.unmatched",
            entity_type="Remittance",
            entity_id=str(remittance.id),
            organization=remittance.organization,
            actor=actor,
            actor_type="agent",
            claim_id=remittance.claim_ref,
            payload={"remittance_number": remittance.remittance_number},
        )
        return {
            "remittance_id": remittance.id,
            "status": remittance.status,
            "decision": AgentDecision.Decision.UNMATCHED,
            "claim_id": None,
        }

    claim = remittance.claim
    # Ensure claim is at least adjudicated for recon path when still submitted
    if claim.status == Claim.Status.SUBMITTED:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.ADJUDICATED,
            actor=actor,
            reason="Remittance received; start reconciliation",
            source="agent",
        )
        claim.refresh_from_db()

    agent, _ = Agent.objects.get_or_create(
        agent_type=Agent.AgentType.RECONCILIATION,
        defaults={"name": "Reconciliation Agent", "version": "1.0.0"},
    )
    run = AgentRun.objects.create(
        claim=claim,
        agent=agent,
        mode=AgentRun.Mode.ASSIST,
        status=AgentRun.Status.RUNNING,
        started_at=timezone.now(),
    )

    lines = compare_lines(remittance)
    lines = infer_line_reasons(remittance)
    evaluation = _evaluate_recon_rules(claim, remittance)
    # Re-infer after rules? keep first pass; citations carry rule evidence
    persist_rule_citations(run, evaluation)
    for citation in RuleCitation.objects.filter(agent_run=run).select_related("rule"):
        rule = citation.rule
        if rule.source == Rule.Source.ECLAIMLINK:
            citation.title = "DHA/DHPO/NABIDH eClaimLink Circular"
            citation.reference = f"eClaimLink Circular - {rule.rule_code}"
            citation.url = f"https://eclaimlink.ae/circulars/{rule.rule_code.lower()}"
        elif rule.source == Rule.Source.DIVERGENCE:
            citation.title = "Medexa Learned Rule (from resolved divergence)"
            citation.reference = f"Learned - scenario:{rule.scenario_key or rule.rule_code}"
        else:
            payer_label = rule.payer.name if rule.payer_id else "Medexa Global"
            citation.title = f"{payer_label} Remittance Policy"
            citation.reference = f"{payer_label} Policy - {rule.rule_code}"
        citation.excerpt = rule.name
        citation.save(update_fields=["title", "reference", "url", "excerpt"])

    decision_value, recommended, confidence, flags, explanation = _decide_with_optional_groq(
        run=run,
        remittance=remittance,
        lines=lines,
        evaluation=evaluation,
    )
    decision = AgentDecision.objects.create(
        agent_run=run,
        decision=decision_value,
        confidence_score=confidence,
        reasoning_text=explanation,
        recommended_action=recommended,
        risk_flags=flags,
        missing_info=list(evaluation.missing_documents),
        governing_rule_code=(
            evaluation.failed[0].rule_code if evaluation.failed else ""
        ),
    )
    cited_ids = list(
        RuleCitation.objects.filter(agent_run=run).values_list("rule_id", flat=True)
    )
    if cited_ids:
        decision.cited_rules.set(cited_ids)

    run.status = AgentRun.Status.COMPLETED
    run.completed_at = timezone.now()
    run.save(update_fields=["status", "completed_at", "updated_at"])
    remittance.agent_run = run
    remittance.save(update_fields=["agent_run", "updated_at"])

    needs_inbox = decision_value in (
        AgentDecision.Decision.NEEDS_REVIEW,
        AgentDecision.Decision.PARTIAL_PAYMENT,
        AgentDecision.Decision.DENIED_LINE,
        AgentDecision.Decision.CONTRACTUAL_WRITE_OFF,
    )
    if needs_inbox:
        upsert_inbox_item(
            claim,
            item_type=InboxItem.ItemType.CLAIM,
            tab_key="reconciliation",
            title=f"Reconciliation: {claim.claim_number}",
            subtitle=f"{decision_value} · {remittance.remittance_number}",
            agent_recommendation=decision_value,
            priority=(
                InboxItem.Priority.HIGH
                if decision_value != AgentDecision.Decision.CONTRACTUAL_WRITE_OFF
                else InboxItem.Priority.NORMAL
            ),
        )

    claim.agent_recommendation = decision_value
    claim.recommendation_score = confidence
    claim.save(
        update_fields=["agent_recommendation", "recommendation_score", "updated_at"]
    )

    log_event(
        action="reconciliation.run",
        entity_type="Remittance",
        entity_id=str(remittance.id),
        organization=claim.organization,
        actor=actor,
        actor_type="agent",
        claim_id=claim.claim_number,
        payload={
            "decision": decision_value,
            "confidence": confidence,
            "failed_rules": [i.rule_code for i in evaluation.failed],
            "line_reasons": [
                {"cpt": ln.cpt_code, "reason": ln.inferred_reason, "denial_code": ln.denial_code}
                for ln in lines
            ],
        },
    )
    return {
        "remittance_id": remittance.id,
        "claim_id": claim.id,
        "agent_run_id": run.id,
        "agent_decision_id": decision.id,
        "decision": decision_value,
        "confidence": confidence,
        "recommended_action": recommended,
        "risk_flags": flags,
        "explanation": explanation,
        "payment_status": remittance.status,
        "lines": [
            {
                "cpt_code": ln.cpt_code,
                "billed_amount": str(ln.billed_amount),
                "paid_amount": str(ln.paid_amount),
                "variance": str(ln.variance),
                "denial_code": ln.denial_code,
                "inferred_reason": ln.inferred_reason,
                "line_status": ln.line_status,
            }
            for ln in lines
        ],
        "cited_rule_ids": cited_ids,
    }


@transaction.atomic
def post_payment(
    remittance: Remittance,
    *,
    actor=None,
    as_write_off: bool = False,
    note: str = "",
) -> list[LedgerEntry]:
    """Post ledger entries and move claim to RECONCILED."""
    claim = remittance.claim
    if claim is None:
        raise ValueError("Cannot post payment for unmatched remittance")

    entries: list[LedgerEntry] = []
    for ln in remittance.lines.all():
        if as_write_off and ln.variance > 0:
            entries.append(
                LedgerEntry.objects.create(
                    organization=claim.organization,
                    claim=claim,
                    claim_line=ln.claim_line,
                    remittance=remittance,
                    amount=ln.paid_amount,
                    entry_type=LedgerEntry.EntryType.PAYMENT,
                    recorded_by=actor,
                    note=note or "Partial payment posted with contractual write-off",
                )
            )
            entries.append(
                LedgerEntry.objects.create(
                    organization=claim.organization,
                    claim=claim,
                    claim_line=ln.claim_line,
                    remittance=remittance,
                    amount=ln.variance,
                    entry_type=LedgerEntry.EntryType.CONTRACTUAL_WRITE_OFF,
                    recorded_by=actor,
                    note=note or f"Contractual write-off {ln.denial_code}".strip(),
                )
            )
        else:
            entries.append(
                LedgerEntry.objects.create(
                    organization=claim.organization,
                    claim=claim,
                    claim_line=ln.claim_line,
                    remittance=remittance,
                    amount=ln.paid_amount,
                    entry_type=LedgerEntry.EntryType.PAYMENT,
                    recorded_by=actor,
                    note=note or "Full remittance payment posted",
                )
            )

    claim.refresh_from_db()
    # Remittance settle: walk FSM to RECONCILED when needed.
    # submission_failed → submitted → adjudicated → reconciled
    if claim.status == Claim.Status.SUBMISSION_FAILED:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.SUBMITTED,
            actor=actor,
            reason="Remittance received; retry submission path for settle",
            source="agent" if not actor else "human",
        )
        claim.refresh_from_db()
    if claim.status == Claim.Status.SUBMITTED:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.ADJUDICATED,
            actor=actor,
            reason="Remittance posting",
            source="agent" if not actor else "human",
        )
        claim.refresh_from_db()
    if claim.status == Claim.Status.ADJUDICATED:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.RECONCILED,
            actor=actor,
            reason="Payment posted to ledger",
            source="agent" if not actor else "human",
        )
    elif claim.status == Claim.Status.UNDERPAID:
        claim_status_service.transition(
            claim,
            to_status=Claim.Status.RECONCILED,
            actor=actor,
            reason="Write-off accepted; settled in ledger",
            source="human",
        )
    elif claim.status != Claim.Status.RECONCILED:
        raise ValueError(
            f"Cannot settle claim from status={claim.status!r}; "
            "expected submitted, submission_failed, adjudicated, underpaid, or reconciled"
        )

    InboxItem.objects.filter(
        claim=claim, tab_key="reconciliation", status=InboxItem.Status.OPEN
    ).update(status=InboxItem.Status.DONE, updated_at=timezone.now())

    log_event(
        action="reconciliation.post_payment",
        entity_type="Remittance",
        entity_id=str(remittance.id),
        organization=claim.organization,
        actor=actor,
        actor_type="user" if actor else "agent",
        claim_id=claim.claim_number,
        payload={"entries": len(entries), "as_write_off": as_write_off},
    )
    return entries


@transaction.atomic
def flag_variance(
    remittance: Remittance,
    *,
    variance_reason: str,
    reasoning: str = "",
    reviewer,
) -> tuple[ReconciliationReview, DenialHandoff | None]:
    """
    Human variance classification. Write-off → ledger settle.
    Underpayment / payer_error → DenialHandoff + UNDERPAID.
    """
    claim = remittance.claim
    if claim is None:
        raise ValueError("Cannot flag variance for unmatched remittance")
    if variance_reason not in ReconciliationReview.VarianceReason.values:
        raise ValueError(f"Invalid variance_reason={variance_reason}")

    latest_run = remittance.agent_run or claim.agent_runs.filter(
        agent__agent_type=Agent.AgentType.RECONCILIATION
    ).order_by("-id").first()
    agent_decision = getattr(latest_run, "decision", None) if latest_run else None

    agent_reason = ""
    if agent_decision:
        agent_reason = agent_decision.decision
    agreed = True
    if agent_decision:
        # Map agent decision to expected variance family
        expected = {
            AgentDecision.Decision.CONTRACTUAL_WRITE_OFF: (
                ReconciliationReview.VarianceReason.CONTRACTUAL_WRITE_OFF
            ),
            AgentDecision.Decision.PARTIAL_PAYMENT: None,  # either underpay or payer_error
            AgentDecision.Decision.DENIED_LINE: (
                ReconciliationReview.VarianceReason.PAYER_ERROR
            ),
        }
        exp = expected.get(agent_decision.decision)
        if exp is not None:
            agreed = variance_reason == exp
        elif agent_decision.decision == AgentDecision.Decision.PARTIAL_PAYMENT:
            agreed = variance_reason in (
                ReconciliationReview.VarianceReason.GENUINE_UNDERPAYMENT,
                ReconciliationReview.VarianceReason.PAYER_ERROR,
            )
        elif agent_decision.decision == AgentDecision.Decision.NEEDS_REVIEW:
            agreed = True  # human is source of truth

    review = ReconciliationReview.objects.create(
        claim=claim,
        remittance=remittance,
        agent_decision=agent_decision,
        reviewer=reviewer,
        variance_reason=variance_reason,
        reasoning=reasoning,
        agreed_with_agent=agreed,
    )

    handoff = None
    if variance_reason == ReconciliationReview.VarianceReason.CONTRACTUAL_WRITE_OFF:
        post_payment(remittance, actor=reviewer, as_write_off=True, note=reasoning)
    else:
        claim.refresh_from_db()
        if claim.status == Claim.Status.ADJUDICATED:
            claim_status_service.transition(
                claim,
                to_status=Claim.Status.UNDERPAID,
                actor=reviewer,
                reason=f"Variance flagged: {variance_reason}",
                source="human",
            )
        elif claim.status == Claim.Status.SUBMITTED:
            claim_status_service.transition(
                claim,
                to_status=Claim.Status.ADJUDICATED,
                actor=reviewer,
                reason="Remittance variance",
                source="human",
            )
            claim.refresh_from_db()
            claim_status_service.transition(
                claim,
                to_status=Claim.Status.UNDERPAID,
                actor=reviewer,
                reason=f"Variance flagged: {variance_reason}",
                source="human",
            )

        payload = {
            "remittance_number": remittance.remittance_number,
            "variance_reason": variance_reason,
            "reviewer_note": reasoning,
            "payer_code": remittance.payer.code if remittance.payer_id else "",
            "lines": [
                {
                    "cpt_code": ln.cpt_code,
                    "billed_amount": str(ln.billed_amount),
                    "paid_amount": str(ln.paid_amount),
                    "variance": str(ln.variance),
                    "denial_code": ln.denial_code,
                    "adjustment_reason": ln.adjustment_reason,
                    "inferred_reason": ln.inferred_reason,
                }
                for ln in remittance.lines.all()
            ],
            "cited_rule_ids": list(
                RuleCitation.objects.filter(agent_run=latest_run).values_list(
                    "rule_id", flat=True
                )
            )
            if latest_run
            else [],
        }
        handoff = DenialHandoff.objects.create(
            claim=claim,
            reconciliation_review=review,
            payload=payload,
            status=DenialHandoff.Status.PENDING,
        )
        upsert_inbox_item(
            claim,
            item_type=InboxItem.ItemType.CLAIM,
            tab_key="reconciliation",
            title=f"Denial handoff: {claim.claim_number}",
            subtitle=variance_reason,
            agent_recommendation=variance_reason,
            priority=InboxItem.Priority.HIGH,
        )

    if not agreed and agent_decision is not None:
        sample = remittance.lines.first()
        scenario = (
            f"payer:{remittance.payer.code if remittance.payer_id else ''}|"
            f"cpt:{sample.cpt_code if sample else ''}|"
            f"code:{(sample.denial_code if sample else '')}|"
            f"agent:{agent_reason}|human:{variance_reason}"
        )
        hr = HumanReview.objects.create(
            claim=claim,
            agent_decision=agent_decision,
            reviewer=reviewer,
            decision=HumanReview.Decision.OVERRIDE,
            correction_category=HumanReview.CorrectionCategory.PAYER_POLICY,
            comments=reasoning or f"Recon variance override → {variance_reason}",
        )
        Divergence.objects.create(
            claim=claim,
            agent_decision=agent_decision,
            human_review=hr,
            workflow_step="reconciliation",
            service_summary=claim.procedure_summary,
            scenario_key=scenario[:255],
            resolution=Divergence.Resolution.HUMAN_CORRECT,
            status=Divergence.Status.OPEN,
            notes=reasoning,
            resolved_by=reviewer,
            resolved_at=timezone.now(),
        )

    log_event(
        action="reconciliation.flag_variance",
        entity_type="ReconciliationReview",
        entity_id=str(review.id),
        organization=claim.organization,
        actor=reviewer,
        actor_type="user",
        claim_id=claim.claim_number,
        payload={
            "variance_reason": variance_reason,
            "agreed_with_agent": agreed,
            "handoff_id": handoff.id if handoff else None,
        },
    )
    return review, handoff

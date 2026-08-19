"""
Reconciliation agent — LLD §3.3.8 tables (remittance -> remit_line ->
reconciliation -> variance) implementing SOW Group I / WP-79...86:

  WP-79 ingest_era        parse ERA into remittance + remit_line, quarantine bad rows
  WP-80 match_lines       correlate remit_line.activity_id -> service_line
  WP-81 classify_lines    Matched | Underpaid | Short-paid | Unmatched per line
  WP-82 rollup            claim-level billed/paid/variance + worklist gate
  WP-83 post_payment      finalize a Matched (or accepted) reconciliation
  WP-84 flag_variance     one open aggregate VarianceCase per reconciliation
  WP-85 route_to_appeal   denial-coded/genuine shortfalls -> denial_case + appeal
  WP-86 exceptions        open_exceptions / resolve_exception worklist, finalize gate

Deterministic throughout — no LLM/Bedrock call in this agent (SOW §3.11: every
WP-79...86 "Means & Area" says rule-driven/deterministic matching, unlike
Groups F/G/J). agent_decision.explanation is a templated string, never a
model completion.
"""
from __future__ import annotations

from datetime import datetime, time, timedelta
from decimal import Decimal
from typing import Any

from django.conf import settings as django_settings
from django.db import transaction
from django.utils import timezone

from apps.agents.models import AgentDecision, Divergence, GraduationCell, ShadowComparison
from apps.audit.services import log_event
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Case, ServiceLine
from apps.claims.services.status import claim_status_service
from apps.common.enums import (
    AgentKind,
    AgentMode,
    AppealAuthor,
    AppealStatus,
    CaseStatusField,
    DenialCategory,
    InvestigationStatus,
    ParseStatus,
    PaymentStatus,
    ReconExceptionKind,
    ReconExceptionResolution,
    ReconExceptionStatus,
    ReconStatus,
    RemitLineStatus,
    SubmissionStatus,
    VarianceReasonCode,
    VarianceStatus,
)
from apps.denials.models import Appeal, DenialCase
from apps.reconciliation import scoring
from apps.reconciliation.models import (
    ReconException,
    Reconciliation,
    RemitLine,
    Remittance,
    Variance,
)

class DuplicateRemittance(ValueError):
    """This ERA transaction reference has already been ingested (§5.8).

    A ValueError subclass so the legacy /api/ views keep returning 400; the
    The ingest endpoint maps it to the specified 409 DUPLICATE_RESOURCE.
    """

    def __init__(self, transaction_reference: str, existing):
        self.transaction_reference = transaction_reference
        self.existing = existing
        super().__init__(
            f"Remittance transaction {transaction_reference!r} was already ingested."
        )


def materiality_tolerance(tenant) -> Decimal:
    """The shortfall below which a line still counts as Matched.

    "Materiality tolerances are configuration, not hard-coded — a facility
    defines what counts as a material variance" (API Specification §5.8, LLD
    §6.5). A one-fils rounding difference must not open a dispute.
    """
    configured = (getattr(tenant, "settings", None) or {}).get(
        "recon_materiality_tolerance_aed"
    )
    if configured is None:
        configured = getattr(django_settings, "RECON_MATERIALITY_TOLERANCE_AED", "0.00")
    return Decimal(str(configured))

_REASON_CODE_FOR_FAMILY = {
    "contractual_write_off": VarianceReasonCode.CONTRACTUAL_WRITE_OFF,
    "denied": VarianceReasonCode.GENUINE_UNDERPAYMENT,
    "genuine_underpayment": VarianceReasonCode.GENUINE_UNDERPAYMENT,
    "payer_error": VarianceReasonCode.PAYER_ERROR,
}

# recon_status ordering, worst-first — a claim's rollup status is the worst
# status among its lines.
_STATUS_SEVERITY = [
    RemitLineStatus.UNMATCHED,
    RemitLineStatus.SHORT_PAID,
    RemitLineStatus.UNDERPAID,
    RemitLineStatus.MATCHED,
]


def _dec(value) -> Decimal:
    if value is None or value == "":
        return Decimal("0")
    return Decimal(str(value))


def _worst_status(statuses: list[str]) -> str:
    for s in _STATUS_SEVERITY:
        if s in statuses:
            return s
    return ReconStatus.UNMATCHED


def _reason_code_for(*, denial_code: str, adjustment_reason: str) -> str:
    family = scoring.family_for_line(denial_code=denial_code or "", adjustment_reason=adjustment_reason or "")
    return _REASON_CODE_FOR_FAMILY.get(family, VarianceReasonCode.PAYER_ERROR)


def _actor_label(actor) -> str:
    if actor is None:
        return "system"
    return getattr(actor, "email", None) or str(getattr(actor, "pk", actor))


def _deadline(value):
    """Coerce a due/deadline date to the aware datetime the column stores.

    `variance.due_at` and `denial_case.deadline_at` are DateTimeFields, but a
    filing deadline is quoted as a day ("appeal by 2026-09-01"). It has to land
    at the *end* of that day in the facility's timezone: taking midnight would
    time-bar work submitted at 10am on the final day. Assigning the bare date
    is not an option either — Django calls utcoffset() on it and raises.
    """
    if value is None or isinstance(value, datetime):
        return value
    return timezone.make_aware(datetime.combine(value, time.max))


# ---------------------------------------------------------------------------
# WP-79 — Ingest
# ---------------------------------------------------------------------------


@transaction.atomic
def ingest_remittance(
    payload: dict[str, Any],
    *,
    tenant=None,
    organization=None,
    allow_replay: bool = False,
) -> Remittance:
    """Parse a Remittance.Advice payload into `remittance` + `remit_line` rows.

    Precondition (SOW WP-79): the settled claim must already be
    `submission_status = Acknowledged`; a claim ID that resolves but isn't
    Acknowledged still ingests (so the advice isn't lost) but every line is
    left Unmatched by match_lines() rather than force-linked.
    Malformed *lines* are skipped and recorded on `remittance.parse_error`
    (parse_status -> Quarantined) instead of failing the whole batch; a
    payload with no resolvable claim reference at all can't be persisted
    (no valid claim_submission_id to hang the row on) and raises ValueError.

    Re-ingesting an already-seen `transaction_reference` raises
    DuplicateRemittance rather than re-parsing (§5.8) — deleting and
    recreating the remit lines would detach the variances and exceptions
    already raised against them. `allow_replay=True` is the deliberate
    re-parse-after-a-mapping-fix path.
    """
    tenant = tenant or organization
    if tenant is None:
        raise ValueError("tenant required")

    payment_reference = (payload.get("payment_reference") or payload.get("remittance_number") or "").strip()
    if not payment_reference:
        raise ValueError("payment_reference is required")

    transaction_reference = (payload.get("transaction_reference") or "").strip() or None
    if transaction_reference and not allow_replay:
        already = Remittance.objects.filter(
            tenant=tenant, transaction_reference=transaction_reference
        ).first()
        if already is not None:
            raise DuplicateRemittance(transaction_reference, already)

    claim_ref = (payload.get("claim_ref") or payload.get("claim_id") or "").strip()
    submission = None
    case = None
    if claim_ref:
        submission = ClaimSubmission.objects.filter(tenant=tenant, claim_id=claim_ref).first()
        if submission is None:
            case = Case.objects.filter(tenant=tenant, case_ref=claim_ref).first()
            if case is not None:
                submission = ClaimSubmission.objects.filter(tenant=tenant, case=case).order_by("-created_at").first()
        else:
            case = submission.case

    if submission is None:
        raise ValueError(f"No claim_submission for claim_ref={claim_ref!r}")

    settlement = payload.get("date_settlement") or payload.get("paid_at")
    if isinstance(settlement, str) and settlement:
        from datetime import date

        settlement = date.fromisoformat(settlement[:10])
    if settlement is None:
        settlement = timezone.now().date()

    line_rows = payload.get("lines") or []
    parse_errors: list[str] = []
    clean_rows = []
    for i, row in enumerate(line_rows, start=1):
        try:
            net = _dec(row.get("net_aed") if row.get("net_aed") is not None else row.get("billed_amount"))
            paid = _dec(row.get("payment_amount_aed") if row.get("payment_amount_aed") is not None else row.get("paid_amount"))
        except Exception as exc:  # noqa: BLE001 - malformed row, don't corrupt the batch
            parse_errors.append(f"line {i}: unparseable amount ({exc})")
            continue
        activity_id = str(row.get("activity_id") or row.get("line_number") or "").strip()
        if not activity_id:
            parse_errors.append(f"line {i}: missing activity_id")
            continue
        clean_rows.append((activity_id, row, net, paid))

    remittance, _ = Remittance.objects.update_or_create(
        tenant=tenant,
        payment_reference=payment_reference,
        # Part of the natural key: one payment reference settles many claims,
        # so keying on it alone would let the batch's second claim overwrite
        # the first claim's advice.
        claim_submission=submission,
        defaults={
            "transaction_reference": transaction_reference,
            # NULL, not "": id_payer is a nullable optional payer reference,
            # and an empty string is a value that compares unequal to NULL.
            "id_payer": payload.get("id_payer") or None,
            "date_settlement": settlement,
            "xml_s3_key": payload.get("xml_s3_key") or f"era/{payment_reference}.xml",
            "received_at": timezone.now(),
            "parse_status": ParseStatus.QUARANTINED if parse_errors else ParseStatus.PARSED,
            "parse_error": "; ".join(parse_errors) or None,
        },
    )
    remittance.lines.all().delete()

    for activity_id, row, net, paid in clean_rows:
        RemitLine.objects.create(
            tenant=tenant,
            remittance=remittance,
            activity_id=activity_id,
            code=(row.get("code") or row.get("cpt_code") or "").strip() or "UNKNOWN",
            net_aed=net,
            payment_amount_aed=paid,
            denial_code_id=row.get("denial_code") or None,
            adjustment_reason=row.get("adjustment_reason") or None,
            status=RemitLineStatus.UNMATCHED,  # set for real by match_lines/classify_lines
        )

    if case is None:
        case = submission.case

    recon, _ = Reconciliation.objects.update_or_create(
        tenant=tenant,
        claim_id=submission.claim_id,
        defaults={
            "case": case,
            "payer": submission.payer,
            "remittance": remittance,
        },
    )

    if parse_errors:
        log_event(
            tenant=tenant,
            case=case,
            actor="agent:reconciliation",
            action="Recon Exception Opened",
            detail=f"{payment_reference}: {len(parse_errors)} unparseable line(s) quarantined",
        )
        for msg in parse_errors:
            ReconException.objects.create(
                tenant=tenant,
                reconciliation=recon,
                kind=ReconExceptionKind.PARSE_FAILURE,
                status=ReconExceptionStatus.OPEN,
                resolution_notes=msg,
            )
        recon.investigation_status = InvestigationStatus.OPEN
        recon.save(update_fields=["investigation_status", "updated_at"])

    return remittance


def _reconciliation_for(remittance: Remittance) -> Reconciliation | None:
    # Always re-fetched (never cached on `remittance`): callers routinely hold
    # the same Python object across ingest -> resolve_exception -> post_payment,
    # and a stale in-memory reconciliation would silently ignore investigation
    # status / rollup changes made via a freshly-fetched instance elsewhere.
    return (
        Reconciliation.objects.filter(
            tenant_id=remittance.tenant_id,
            claim_id=remittance.claim_submission.claim_id,
        )
        .order_by("-created_at")
        .first()
    )


# ---------------------------------------------------------------------------
# WP-80 — Match
# ---------------------------------------------------------------------------


def match_lines(remittance: Remittance) -> list[RemitLine]:
    """Correlate each remit_line to its submitted activity by activity_id.

    Gated on the claim already being Acknowledged (WP-79 precondition) — a
    remittance for a not-yet-acknowledged claim ingests but every line stays
    unmatched rather than being force-linked to activities that haven't
    actually been billed yet.
    """
    case = remittance.claim_submission.case
    lines = list(remittance.lines.select_related("service_line"))
    if case.submission_status != SubmissionStatus.ACKNOWLEDGED:
        for ln in lines:
            if ln.service_line_id is not None:
                ln.service_line = None
                ln.save(update_fields=["service_line"])
        return lines

    service_lines_by_activity = {
        sl.activity_id: sl for sl in ServiceLine.objects.filter(case=case)
    }
    for ln in lines:
        matched = service_lines_by_activity.get(ln.activity_id)
        if ln.service_line_id != (matched.id if matched else None):
            ln.service_line = matched
            ln.save(update_fields=["service_line"])
    return lines


# ---------------------------------------------------------------------------
# WP-81 — Classify
# ---------------------------------------------------------------------------


def classify_lines(remittance: Remittance) -> list[RemitLine]:
    """Matched | Underpaid | Short-paid | Unmatched per line.

    Authoritative rule (LLD Group I WP-81): a shortfall carrying a denial
    code / adjustment reason is Underpaid; a shortfall with no stated reason
    is Short-paid. No submitted activity to compare against => Unmatched.
    """
    tolerance = materiality_tolerance(remittance.tenant)
    lines = list(remittance.lines.all())
    for ln in lines:
        if ln.service_line_id is None:
            status = RemitLineStatus.UNMATCHED
        else:
            variance = ln.net_aed - ln.payment_amount_aed
            has_reason = bool(ln.denial_code_id or ln.adjustment_reason)
            if variance <= tolerance:
                status = RemitLineStatus.MATCHED
            elif has_reason:
                status = RemitLineStatus.UNDERPAID
            else:
                status = RemitLineStatus.SHORT_PAID
        if ln.status != status:
            ln.status = status
            ln.save(update_fields=["status"])
    return lines


# ---------------------------------------------------------------------------
# WP-82 — Roll-up
# ---------------------------------------------------------------------------


@transaction.atomic
def rollup(remittance: Remittance) -> Reconciliation:
    """Claim-level billed/paid/variance totals + WP-86 investigation gate."""
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")

    lines = list(remittance.lines.all())
    statuses = [ln.status for ln in lines]
    recon.billed_aed = sum((ln.net_aed for ln in lines), Decimal("0"))
    recon.paid_aed = sum((ln.payment_amount_aed for ln in lines), Decimal("0"))
    recon.variance_aed = recon.billed_aed - recon.paid_aed
    recon.status = _worst_status(statuses)
    recon.remittance = remittance
    recon.save(update_fields=["billed_aed", "paid_aed", "variance_aed", "status", "remittance", "updated_at"])

    open_exceptions(recon)
    return recon


# ---------------------------------------------------------------------------
# WP-86 — Unmatched-line investigation worklist
# ---------------------------------------------------------------------------


def open_exceptions(reconciliation: Reconciliation) -> list[ReconException]:
    """Ensure every Unmatched/missing line has an Open recon_exception.

    Two shapes of "unmatched" per the DoD ("no reconciliation is finalized
    while Unmatched lines remain"):
      - ExtraRemitLine: an ERA line that didn't correlate to any activity.
      - MissingRemitLine: a submitted activity the ERA never mentioned at all
        (no remit_line row exists for it, so it can't carry a status).
    Idempotent — re-running rollup() never duplicates an already-open row.
    """
    remittance = reconciliation.remittance
    if remittance is None:
        return []

    # Keyed on activity_id across ALL statuses, not just Open. Two reasons:
    # once a line has been triaged (even resolved as "documented data
    # discrepancy", i.e. not actually fixed) re-running rollup() must not
    # resurrect it; and re-ingest recreates remit_line rows with new UUIDs, so
    # a FK-keyed check would not recognise them as the same finding.
    triaged = {
        (kind, activity)
        for kind, activity in ReconException.objects.filter(
            reconciliation=reconciliation
        ).values_list("kind", "activity_id")
    }
    opened: list[ReconException] = []

    def _open(kind: str, activity_id: str, **links) -> None:
        if not activity_id or (kind, activity_id) in triaged:
            return
        triaged.add((kind, activity_id))
        opened.append(
            ReconException.objects.create(
                tenant=reconciliation.tenant,
                reconciliation=reconciliation,
                kind=kind,
                activity_id=activity_id,
                **links,
            )
        )

    for ln in remittance.lines.filter(service_line__isnull=True):
        _open(ReconExceptionKind.EXTRA_REMIT_LINE, ln.activity_id, remit_line=ln)

    case = reconciliation.case
    if case is not None and case.submission_status == SubmissionStatus.ACKNOWLEDGED:
        matched_ids = set(
            remittance.lines.exclude(service_line__isnull=True).values_list("service_line_id", flat=True)
        )
        for sl in ServiceLine.objects.filter(case=case).exclude(id__in=matched_ids):
            _open(ReconExceptionKind.MISSING_REMIT_LINE, sl.activity_id, service_line=sl)

    has_open = ReconException.objects.filter(reconciliation=reconciliation, status=ReconExceptionStatus.OPEN).exists()
    if has_open and reconciliation.investigation_status != InvestigationStatus.OPEN:
        reconciliation.investigation_status = InvestigationStatus.OPEN
        reconciliation.save(update_fields=["investigation_status", "updated_at"])
    if opened:
        log_event(
            tenant=reconciliation.tenant,
            case=reconciliation.case,
            actor="agent:reconciliation",
            action="Recon Exception Opened",
            detail=f"{len(opened)} exception(s) opened for {reconciliation.claim_id}",
        )
    return opened


@transaction.atomic
def resolve_exception(
    exception: ReconException,
    *,
    resolution_kind: str,
    notes: str = "",
    resolved_by=None,
) -> ReconException:
    """Close one WP-86 worklist item: Correlated | UnpaidActivity | DataDiscrepancy."""
    if resolution_kind not in ReconExceptionResolution.values:
        raise ValueError(f"Invalid resolution_kind={resolution_kind!r}")
    if exception.status != ReconExceptionStatus.OPEN:
        return exception

    exception.status = ReconExceptionStatus.RESOLVED
    exception.resolution_kind = resolution_kind
    exception.resolution_notes = notes or exception.resolution_notes
    exception.resolved_by = resolved_by
    exception.resolved_at = timezone.now()
    exception.save(
        update_fields=[
            "status",
            "resolution_kind",
            "resolution_notes",
            "resolved_by",
            "resolved_at",
            "updated_at",
        ]
    )

    recon = exception.reconciliation
    still_open = ReconException.objects.filter(reconciliation=recon, status=ReconExceptionStatus.OPEN).exists()
    if not still_open and recon.investigation_status == InvestigationStatus.OPEN:
        recon.investigation_status = InvestigationStatus.RESOLVED
        recon.save(update_fields=["investigation_status", "updated_at"])

    # Only a Correlated resolution means the underlying match was actually
    # fixed out-of-band, so only that one changes the totals. Recomputing
    # after UnpaidActivity/DataDiscrepancy re-derived a rollup from unchanged
    # lines and overwrote investigation_status back to Open.
    if resolution_kind == ReconExceptionResolution.CORRELATED and recon.remittance_id is not None:
        rollup(recon.remittance)
        recon.refresh_from_db()

    log_event(
        tenant=exception.tenant,
        case=recon.case,
        actor=_actor_label(resolved_by),
        action="Recon Exception Resolved",
        detail=f"{exception.kind} -> {resolution_kind}: {notes}",
    )
    return exception


# ---------------------------------------------------------------------------
# Human-collaboration mode (graduation_cell) + shadow-comparison logging
# ---------------------------------------------------------------------------


def _graduation_mode(tenant, payer) -> str:
    if payer is None:
        return AgentMode.SHADOW
    cell = GraduationCell.objects.filter(
        tenant=tenant, agent_id=AgentKind.RECONCILIATION, payer=payer.payer_code
    ).first()
    return cell.mode if cell else AgentMode.SHADOW


def _record_comparison(recon: Reconciliation, *, human_decision: str) -> None:
    """Log agent-vs-human agreement/divergence for every human-triggered action.

    Runs regardless of graduation mode (Shadow/Assist/Autonomous) — mode only
    gates whether the agent's *own* action executes automatically; comparing
    what actually happened against what the agent proposed is unconditional.
    """
    decision_row = (
        AgentDecision.objects.filter(tenant=recon.tenant, case=recon.case, agent=AgentKind.RECONCILIATION)
        .order_by("-created_at")
        .first()
    )
    if decision_row is None:
        return
    is_divergence = str(human_decision) != str(decision_row.decision)
    comparison = ShadowComparison.objects.create(
        tenant=recon.tenant,
        case=recon.case,
        human_decision=str(human_decision),
        agent_decision=decision_row.decision,
        is_divergence=is_divergence,
        detected_at=timezone.now(),
    )
    if is_divergence:
        Divergence.objects.create(
            tenant=recon.tenant,
            case=recon.case,
            shadow_comparison=comparison,
            agent=AgentKind.RECONCILIATION,
            payer=recon.payer.payer_code if recon.payer_id else "",
            detected_at=timezone.now(),
        )


# ---------------------------------------------------------------------------
# Orchestration + WP-83/84/85 actions
# ---------------------------------------------------------------------------


@transaction.atomic
def run_reconciliation(remittance: Remittance, *, actor=None, mode=None) -> dict:
    """WP-80..82 pipeline + agent_decision, then Autonomous-mode auto-action."""
    match_lines(remittance)
    classify_lines(remittance)
    recon = rollup(remittance)

    if recon.status == ReconStatus.MATCHED:
        decision, action = "Matched", "Post payment"
    elif recon.status in (ReconStatus.UNDERPAID, ReconStatus.SHORT_PAID):
        decision, action = recon.status, "Flag variance / route to denials"
    else:
        decision, action = "Unmatched", "Investigate unmatched lines"

    agent_decision = AgentDecision.objects.create(
        tenant=remittance.tenant,
        case=recon.case,
        agent=AgentKind.RECONCILIATION,
        decision=decision,
        explanation=f"billed={recon.billed_aed} paid={recon.paid_aed} variance={recon.variance_aed}",
        rule_cited=None,
        readiness_score=None,
        inputs_ref={"remittance_id": str(remittance.id), "payment_reference": remittance.payment_reference},
    )
    recon.agent_decision = agent_decision
    recon.save(update_fields=["agent_decision", "updated_at"])

    log_event(
        tenant=remittance.tenant,
        case=recon.case,
        actor=_actor_label(actor) if actor else "agent:reconciliation",
        action="Agent Decision",
        detail=f"Recon {recon.claim_id}: {decision}",
    )

    graduation_mode = mode or _graduation_mode(remittance.tenant, recon.payer)
    if graduation_mode == AgentMode.AUTONOMOUS and recon.investigation_status != InvestigationStatus.OPEN:
        if recon.status == ReconStatus.MATCHED:
            post_payment(remittance, reviewer=None, note="Autonomous auto-post")
        elif recon.status in (ReconStatus.UNDERPAID, ReconStatus.SHORT_PAID):
            try:
                flag_variance(remittance, reviewer=None)
            except ValueError:
                pass  # duplicate open variance — nothing new to do

    return {
        "remittance_id": remittance.id,
        "reconciliation_id": recon.id,
        "status": recon.status,
        "decision": decision,
        "recommended_action": action,
        "billed_aed": str(recon.billed_aed),
        "paid_aed": str(recon.paid_aed),
        "variance_aed": str(recon.variance_aed),
        "investigation_status": recon.investigation_status,
        "mode": graduation_mode,
    }


@transaction.atomic
def post_payment(remittance: Remittance, *, reviewer=None, note: str = "") -> Reconciliation:
    """WP-83: finalize. Blocked while WP-86 investigation is Open."""
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")
    if recon.posted_at:
        return recon
    if recon.investigation_status == InvestigationStatus.OPEN:
        raise ValueError("Cannot post payment while unmatched lines are under investigation.")

    recon.posted_at = timezone.now()
    recon.save(update_fields=["posted_at", "updated_at"])

    if recon.status == ReconStatus.MATCHED:
        new_payment_status = PaymentStatus.PAID
    elif recon.paid_aed > 0:
        new_payment_status = PaymentStatus.PARTIALLY_PAID
    else:
        new_payment_status = PaymentStatus.DENIED
    claim_status_service.transition(
        recon.case,
        to_status=new_payment_status,
        actor=reviewer,
        reason=note or f"Posted {recon.claim_id}",
        field=CaseStatusField.PAYMENT_STATUS,
    )

    if reviewer is not None:
        _record_comparison(recon, human_decision="Matched" if recon.status == ReconStatus.MATCHED else recon.status)

    log_event(
        tenant=remittance.tenant,
        case=recon.case,
        actor=_actor_label(reviewer),
        action="Payment Posted",
        detail=note or f"Posted {recon.claim_id}",
    )
    return recon


def _agent_dbg(hypothesis_id: str, location: str, message: str, data: dict) -> None:
    # #region agent log
    import json
    import time
    from pathlib import Path

    payload = {
        "sessionId": "b083be",
        "runId": "pre-fix",
        "hypothesisId": hypothesis_id,
        "location": location,
        "message": message,
        "data": data,
        "timestamp": int(time.time() * 1000),
    }
    try:
        p = Path("/home/marshy/AST-Work/.cursor/debug-b083be.log")
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as f:
            f.write(json.dumps(payload, default=str) + "\n")
    except Exception:
        pass
    # #endregion


@transaction.atomic
def flag_variance(
    remittance: Remittance,
    *,
    reviewer=None,
    reason_code: str | None = None,
    reasoning: str = "",
    owner=None,
    owner_name: str = "",
    due_date=None,
) -> Variance:
    """WP-84: one open aggregate VarianceCase per reconciliation, then WP-85 routing.

    amount_aed aggregates every Underpaid/Short-paid line on the claim (not
    one row per line) per the Jira "VarianceCase" DoD. A duplicate flag while
    one is already Investigating is rejected outright, matching "a duplicate
    flag on an open case is rejected" literally (not silently deduplicated).
    """
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")
    if recon.investigation_status == InvestigationStatus.OPEN:
        raise ValueError("Cannot flag variance while unmatched lines are under investigation.")

    if Variance.objects.filter(reconciliation=recon, status=VarianceStatus.INVESTIGATING).exists():
        raise ValueError("An open variance case already exists for this reconciliation.")

    short_lines = [
        ln for ln in remittance.lines.all() if ln.status in (RemitLineStatus.UNDERPAID, RemitLineStatus.SHORT_PAID)
    ]
    if not short_lines:
        raise ValueError("No shortfall lines to flag")

    first = short_lines[0]
    amount = sum((ln.net_aed - ln.payment_amount_aed for ln in short_lines), Decimal("0"))
    denial_code = first.denial_code_id or None
    resolved_reason_code = reason_code or _reason_code_for(
        denial_code=denial_code or "", adjustment_reason=first.adjustment_reason or ""
    )
    # #region agent log
    _agent_dbg(
        "B",
        "services.py:flag_variance:pre_create",
        "flag_variance shortfall inputs",
        {
            "claim_id": getattr(recon, "claim_id", None),
            "remittance_tenant": str(remittance.tenant_id),
            "denial_code": denial_code,
            "adjustment_reason": first.adjustment_reason or "",
            "resolved_reason_code": resolved_reason_code,
            "amount": str(amount),
            "reviewer_tenant": str(getattr(reviewer, "tenant_id", None)),
            "reviewer_id": str(getattr(reviewer, "id", None)),
        },
    )
    # #endregion

    if owner is None and owner_name:
        from apps.accounts.models import AppUser

        owner = AppUser.objects.filter(tenant=remittance.tenant, email__iexact=owner_name).first()

    variance = Variance.objects.create(
        tenant=remittance.tenant,
        reconciliation=recon,
        remit_line=first,
        service_line=first.service_line,
        amount_aed=amount,
        denial_code_id=denial_code,
        reason=reasoning or resolved_reason_code,
        reason_code=resolved_reason_code,
        status=VarianceStatus.INVESTIGATING,
        owner=owner,
        due_at=_deadline(due_date),
    )

    if resolved_reason_code != VarianceReasonCode.CONTRACTUAL_WRITE_OFF:
        route_to_appeal(variance, reviewer=reviewer)

    # #region agent log
    variance.refresh_from_db()
    _agent_dbg(
        "B",
        "services.py:flag_variance:post_route",
        "flag_variance after route_to_appeal",
        {
            "variance_id": str(variance.id),
            "routed_to_appeal": variance.routed_to_appeal,
            "appeal_id": str(variance.appeal_id) if variance.appeal_id else None,
            "variance_denial_code": variance.denial_code_id,
            "reason_code": variance.reason_code,
            "variance_tenant": str(variance.tenant_id),
        },
    )
    # #endregion

    new_payment_status = PaymentStatus.PARTIALLY_PAID if recon.paid_aed > 0 else PaymentStatus.DENIED
    claim_status_service.transition(
        recon.case,
        to_status=new_payment_status,
        actor=reviewer,
        reason=f"Variance flagged: {resolved_reason_code}",
        field=CaseStatusField.PAYMENT_STATUS,
    )

    if reviewer is not None:
        _record_comparison(recon, human_decision=recon.status)

    log_event(
        tenant=remittance.tenant,
        case=recon.case,
        actor=_actor_label(reviewer),
        action="Variance Flagged",
        detail=f"{resolved_reason_code}: {amount}",
    )
    return variance


@transaction.atomic
def route_to_appeal(variance: Variance, *, reviewer=None) -> Variance:
    """WP-85: route a denial-coded shortfall to denial_case + a drafted appeal.

    Two exclusions, both required rather than incidental:

      ContractualWriteOff — "contractual write-offs must be successfully
      excluded from routing" (WP-85 DoD). There is nothing to recover.

      No denial code — WP-85 routes *denial-coded* shortfalls, and a
      Short-paid line is by definition one the payer reduced without stating
      a reason: "a distinct case, because there is nothing to appeal against
      until the payer explains" (API Specification §5.8). The variance stays
      open for a human to chase the explanation; drafting an appeal that
      rebuts nothing, against a placeholder dictionary code invented to
      satisfy denial_case.denial_code NOT NULL, is not a recovery step.
    """
    if variance.routed_to_appeal:
        # #region agent log
        _agent_dbg(
            "B",
            "services.py:route_to_appeal:already",
            "route skipped already routed",
            {"variance_id": str(variance.id)},
        )
        # #endregion
        return variance
    if variance.reason_code == VarianceReasonCode.CONTRACTUAL_WRITE_OFF:
        # #region agent log
        _agent_dbg(
            "B",
            "services.py:route_to_appeal:writeoff",
            "route skipped contractual write-off",
            {"variance_id": str(variance.id), "reason_code": variance.reason_code},
        )
        # #endregion
        return variance

    recon = variance.reconciliation
    denial_code = variance.denial_code_id
    if not denial_code:
<<<<<<< Updated upstream
        # #region agent log
        _agent_dbg(
            "B",
            "services.py:route_to_appeal:no_code",
            "route skipped — no denial code (WP-85)",
            {
                "variance_id": str(variance.id),
                "claim_id": recon.claim_id if recon else None,
                "reason_code": variance.reason_code,
            },
        )
        # #endregion
        return variance
=======
        # Reviewer named a payer error: there is something to recover even when
        # the ERA line had no CARC. Use the dictionary payer-pricing code rather
        # than inventing UNSPECIFIED (denial_case.denial_code is NOT NULL).
        if variance.reason_code != VarianceReasonCode.PAYER_ERROR:
            return variance
        from apps.claims.models import DenialCode
        from apps.common.enums import DenialFamily

        DenialCode.objects.get_or_create(
            code="PRCE-002",
            defaults={"description": "Payer pricing / payment error", "family": DenialFamily.PRCE},
        )
        denial_code = "PRCE-002"
        variance.denial_code_id = denial_code
        variance.save(update_fields=["denial_code", "updated_at"])
>>>>>>> Stashed changes

    category = DenialCategory.CODING
    code_u = (denial_code or "").upper()
    if code_u.startswith("AUTH"):
        category = DenialCategory.AUTHORIZATION
    elif code_u.startswith("MNEC"):
        category = DenialCategory.MEDICAL_NECESSITY
    elif code_u.startswith("PRCE") or code_u.startswith("BENX"):
        category = DenialCategory.BENEFIT_LIMIT

    # The appeal window runs from settlement — the date the payer's decision
    # was communicated — not from whenever the agent happened to run.
    window_days = scoring.appeal_window_days(variance.tenant)
    settled = recon.remittance.date_settlement if recon.remittance_id else None
    settled = settled or timezone.localdate()
    deadline = _deadline(settled + timedelta(days=window_days))
    days_remaining = (deadline - timezone.now()).days

    score = scoring.appeal_score(
        amount_aed=variance.amount_aed,
        days_remaining=days_remaining,
        window_days=window_days,
        tenant=variance.tenant,
        payer=recon.payer,
    )

    denial = DenialCase.objects.create(
        tenant=variance.tenant,
        case=recon.case,
        claim_id=recon.claim_id,
        payer=recon.payer,
        denial_code_id=denial_code,
        category=category,
        amount_aed=variance.amount_aed,
        deadline_at=deadline,
        winnability=score["winnability"],
        status=AppealStatus.PENDING,
    )
    appeal = Appeal.objects.create(
        tenant=variance.tenant,
        denial_case=denial,
        status=AppealStatus.DRAFT,
        drafted_by=AppealAuthor.AGENT,
        evidence=[],
        urgency_score=score["urgency"],
        value_score=score["value"],
        winnability_score=score["winnability"],
        priority_score=score["total"],
    )
    # `status` stays Investigating and the routing is carried by
    # `routed_to_appeal`: variance.status is the dispute lifecycle, and its
    # partial unique index (one Investigating row per reconciliation) is what
    # enforces WP-84's "a duplicate flag on an open case is rejected". The
    # spec's ROUTED_TO_APPEAL filter value is projected from the flag (§5.8).
    variance.routed_to_appeal = True
    variance.appeal = appeal
    variance.save(update_fields=["routed_to_appeal", "appeal", "updated_at"])
    # #region agent log
    _agent_dbg(
        "A",
        "services.py:route_to_appeal:created",
        "DenialCase + Appeal created",
        {
            "denial_id": str(denial.id),
            "denial_tenant": str(denial.tenant_id),
            "denial_claim_id": denial.claim_id,
            "denial_status": denial.status,
            "appeal_id": str(appeal.id),
            "appeal_status": appeal.status,
            "amount_aed": str(denial.amount_aed),
        },
    )
    # #endregion
    return variance


@transaction.atomic
def resolve_variance(
    remittance: Remittance,
    *,
    outcome: str,
    reviewer=None,
    resolved_amount=None,
) -> Variance:
    """Close the open VarianceCase on a remittance's reconciliation.

    outcome='recovered' -> VarianceStatus.Recovered (appeal/payer paid up);
    outcome='written_off' -> VarianceStatus.WrittenOff.
    """
    if outcome not in ("recovered", "written_off"):
        raise ValueError(f"Invalid outcome={outcome!r}")
    recon = _reconciliation_for(remittance)
    if recon is None:
        raise ValueError("No reconciliation for remittance")
    variance = Variance.objects.filter(reconciliation=recon, status=VarianceStatus.INVESTIGATING).order_by("-created_at").first()
    if variance is None:
        raise ValueError("No open variance to resolve")

    variance.status = VarianceStatus.RECOVERED if outcome == "recovered" else VarianceStatus.WRITTEN_OFF
    variance.resolved_aed = _dec(resolved_amount) if resolved_amount is not None else variance.amount_aed
    variance.resolved_at = timezone.now()
    variance.save(update_fields=["status", "resolved_aed", "resolved_at", "updated_at"])

    new_payment_status = PaymentStatus.PAID if outcome == "recovered" else PaymentStatus.RECONCILED
    claim_status_service.transition(
        recon.case,
        to_status=new_payment_status,
        actor=reviewer,
        reason=f"Variance resolved: {outcome}",
        field=CaseStatusField.PAYMENT_STATUS,
    )
    if not recon.posted_at:
        recon.posted_at = timezone.now()
        recon.save(update_fields=["posted_at", "updated_at"])

    if reviewer is not None:
        _record_comparison(recon, human_decision=variance.status)

    log_event(
        tenant=remittance.tenant,
        case=recon.case,
        actor=_actor_label(reviewer),
        action="Variance Resolved",
        detail=outcome,
    )
    return variance


@transaction.atomic
def review_agent_decision(
    remittance: Remittance,
    *,
    decision: str,
    reviewer,
    override_reason: str = "",
    **kwargs,
) -> dict:
    """Accept/reject the agent's recon decision (HumanReview table removed — audit only)."""
    recon = _reconciliation_for(remittance)
    if recon is not None:
        _record_comparison(recon, human_decision=decision)
    log_event(
        tenant=remittance.tenant,
        case=recon.case if recon else None,
        actor=_actor_label(reviewer),
        action="Approve" if decision in ("accept", "accepted") else "Override",
        detail=override_reason or decision,
    )
    return {"status": decision, "remittance_id": remittance.id}


def ingest_era(*, tenant_id, payer_code=None, era_data, actor="live_runner", correlation_id=None):
    """Alias for ingest_remittance using tenant_id and era_data."""
    from apps.accounts.models import Tenant
    tenant = Tenant.objects.filter(id=tenant_id).first() if not isinstance(tenant_id, Tenant) else tenant_id
    if not tenant:
        raise ValueError(f"Tenant {tenant_id} not found")
    return ingest_remittance(era_data, tenant=tenant)


def rollup_claim(*, tenant_id, remittance_id):
    """Perform line classification and rollup for a remittance."""
    from apps.reconciliation.models import Remittance
    remit = Remittance.objects.filter(id=remittance_id).first()
    if remit:
        classify_lines(remit)
        return rollup(remit)
    return None


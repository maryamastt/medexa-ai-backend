"""
apps/rules/evaluation.py

Rule-layer orchestration — LLD §3.3.10, §3.5; SOW WP-63/64/65 (rule-layer
citations), WP-105; API Spec §4.8/§5.10 (citation payload shape).

matching.py answers "which rule in one table wins". This file answers the
question the API actually asks: "what does Medexa say about this case, across
every rule register, and what do we cite for it?"

Four registers feed one verdict, and they split into two kinds. rule and
admission_rule carry condition text, so they can fire and can fail.
regulatory_rule and brvr_rule carry no condition at all (LLD pp.43-44) — they
are citation registers, imported verbatim from DHA sources. A register rule
can never fail anything; it exists so a decision letter can say which
regulation it was made under. Conflating the two kinds is how engines end up
either unable to cite regulations, or inventing conditions that were never in
the source law.

Layer outcomes combine by worst-wins (Fail > Warning > Pass). That operation
is commutative, so the final verdict provably does not depend on the order
the layers happened to run in.
"""
from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Protocol

from django.db.models import Q
from django.utils import timezone

from apps.common.enums import (
    CitationSource,
    EclaimTransactionType,
    RegulatoryCategory,
    RuleLayer,
    RuleLayerOutcome,
    RuleSource,
)
from apps.rules.matching import MatchResult, RuleMatch, RuleSkip, match_rules
from apps.rules.models import (
    AdmissionRule,
    BrvrRule,
    RegulatoryRule,
    Rule,
    RuleVersion,
)
from apps.rules.selectors import RuleContext

_SEVERITY: dict[str, int] = {
    RuleLayerOutcome.PASS: 0,
    RuleLayerOutcome.WARNING: 1,
    RuleLayerOutcome.FAIL: 2,
}

_CITATION_SOURCE_BY_RULE_SOURCE: dict[str, str] = {
    RuleSource.MEDEXA: CitationSource.MEDEXA,
    RuleSource.LEARNED: CitationSource.LEARNED,
}


def combine_outcomes(outcomes: Iterable[str]) -> str:
    """
    Fold many outcomes into one by worst-wins: Fail beats Warning beats Pass.

    Empty input yields Pass — the identity element. That is the correct answer
    to "no rules had anything to say", not a special case bolted on.

    An outcome missing from _SEVERITY is scored as maximally severe rather
    than defaulting to Pass. If a future enum value reaches this function
    before this table is updated, the system must over-report severity, never
    silently downgrade an unrecognised verdict to "fine".
    """
    return max(
        outcomes,
        key=lambda outcome: _SEVERITY.get(outcome, _SEVERITY[RuleLayerOutcome.FAIL]),
        default=RuleLayerOutcome.PASS,
    )


@dataclass(frozen=True, slots=True)
class RuleCitation:
    """
    One line of the "why" behind a decision — API Spec §4.8/§5.10.

    ruleset_version is what makes a decision replayable: it pins the exact
    RuleVersion text that produced this outcome, so a 2031 audit can re-run
    the 2026 logic rather than today's edited version of it.
    """

    source: str
    code: str
    outcome: str
    text: str
    rule_id: uuid.UUID | None = None
    ruleset_version: str = ""


@dataclass(frozen=True, slots=True)
class LayerResult:
    """
    What one layer of the pipeline concluded. Kept separate rather than
    flattened straight into citations because the API and the reviewer UI both
    need to show which layer blocked a case, not just that something did.
    """

    layer: str
    outcome: str
    citations: tuple[RuleCitation, ...] = ()
    skipped: tuple[RuleSkip, ...] = ()
    escalate: bool = False


@dataclass(frozen=True, slots=True)
class RuleEvaluationResult:
    """
    The complete Group K answer for one case, and the only object callers
    outside this app should need.

    as_of is stored, not implied: the same case evaluated on two different
    days can legitimately give two different answers as rule versions take
    effect, and the audit record has to say which day's rules were used.
    """

    outcome: str
    as_of: date
    layers: tuple[LayerResult, ...] = ()

    @property
    def citations(self) -> tuple[RuleCitation, ...]:
        return tuple(
            citation for layer in self.layers for citation in layer.citations
        )

    @property
    def skipped(self) -> tuple[RuleSkip, ...]:
        return tuple(skip for layer in self.layers for skip in layer.skipped)

    @property
    def needs_escalation(self) -> bool:
        return any(layer.escalate for layer in self.layers)

    @property
    def blocked(self) -> bool:
        return self.outcome == RuleLayerOutcome.FAIL


class RuleLayerEvaluator(Protocol):
    """
    The contract every layer implements — a name and one method.

    Structural, not inherited, exactly like _Scoreable in selectors.py: a
    layer qualifies by having the right shape, not by subclassing anything.
    Adding a fifth register later means writing a new class, never editing
    evaluate_rules() below. That is the open-closed principle with a type
    annotation enforcing it.
    """

    layer: str

    def evaluate(self, context: RuleContext, as_of: date) -> LayerResult: ...


def _effective_versions(
    rule_ids: Sequence[uuid.UUID], as_of: date
) -> dict[uuid.UUID, RuleVersion]:
    """
    The RuleVersion in force on `as_of` for each rule, in ONE query.

    "In force" is an interval test: published on or before as_of, and either
    never closed out or closed on/after it. That is what LLD §3.3.10's
    effective_date/effective_to pair means, and it is why a decision made last
    March replays against last March's logic instead of today's.

    The alternative — one query per matched rule — is the classic N+1: 30
    matched rules become 31 round trips. One IN-query plus a dict lookup is
    31 trips reduced to 1, and turns per-rule lookup from a database call into
    an O(1) hash hit.
    """
    if not rule_ids:
        return {}

    versions = RuleVersion.objects.filter(
        Q(effective_to__isnull=True) | Q(effective_to__gte=as_of),
        rule_id__in=rule_ids,
        effective_date__lte=as_of,
    ).order_by("rule_id", "-version")

    latest: dict[uuid.UUID, RuleVersion] = {}
    for version in versions:
        latest.setdefault(version.rule_id, version)
    return latest


def _citation_source(rule: Rule | AdmissionRule) -> str:
    """
    Which of the five API-facing citation sources this rule belongs to.

    Rule carries an explicit source column (Medexa | Learned). AdmissionRule
    has no such column at all — LLD p.44 — because every row in that table is
    an inpatient rule by definition. So the table a rule came from IS the
    classification, and there is nothing to look up.
    """
    if isinstance(rule, AdmissionRule):
        return CitationSource.INPATIENT
    return _CITATION_SOURCE_BY_RULE_SOURCE.get(rule.source, CitationSource.MEDEXA)


def _fallback_outcome(rule: Rule | AdmissionRule) -> str:
    """
    What outcome to cite when no RuleVersion is in force for a fired rule.

    The answer differs by table, and the difference is not arbitrary. A Rule
    with no effective version is a data gap — someone authored a rule and
    never published logic for it — so Warning, loudly. An AdmissionRule has no
    versions by design (no rule_version rows point at that table), so its
    absence is the normal state and must not manufacture a Warning on every
    inpatient case. Same missing value, two different meanings.
    """
    if isinstance(rule, AdmissionRule):
        return RuleLayerOutcome.PASS
    return RuleLayerOutcome.WARNING


def _build_citation(
    match: RuleMatch, version: RuleVersion | None
) -> RuleCitation:
    """Turn one fired rule plus its in-force version into an API citation."""
    if version is None:
        return RuleCitation(
            source=_citation_source(match.rule),
            code=match.code,
            outcome=_fallback_outcome(match.rule),
            text=match.handling,
            rule_id=match.rule.id,
        )

    return RuleCitation(
        source=_citation_source(match.rule),
        code=match.code,
        outcome=version.outcome,
        text=version.text or match.handling,
        rule_id=match.rule.id,
        ruleset_version=version.ruleset_version,
    )


def _layer_from_match(layer: str, result: MatchResult, as_of: date) -> LayerResult:
    """
    Convert matching.py's ranked output into one layer of this file's answer.

    The last step is the one worth reading twice: an unevaluable rule or an
    unresolved conflict lifts the layer to at least Warning. A layer that
    reported a clean Pass while quietly failing to evaluate one of its rules
    would be lying by omission — and that is exactly the lie RuleSkip was
    built to make impossible.
    """
    rule_ids = [
        match.rule.id for match in result.matches if isinstance(match.rule, Rule)
    ]
    versions = _effective_versions(rule_ids, as_of)

    citations = tuple(
        _build_citation(match, versions.get(match.rule.id))
        for match in result.matches
    )

    outcome = combine_outcomes(citation.outcome for citation in citations)
    if result.skipped or result.needs_escalation:
        outcome = combine_outcomes([outcome, RuleLayerOutcome.WARNING])

    return LayerResult(
        layer=layer,
        outcome=outcome,
        citations=citations,
        skipped=result.skipped,
        escalate=result.needs_escalation,
    )


class BusinessRuleLayer:
    """
    The executable layer: rule (Medexa + Learned) and, for inpatient cases,
    admission_rule — WP-63/64/65, WP-104, WP-105.

    Medexa and Learned rules are evaluated TOGETHER in one ranking, not as two
    separate layers, and that is deliberate. Precedence and conflict detection
    only work across rules that are ranked against each other; split them and
    a Learned rule that contradicts a DHA rule at equal specificity would win
    its own private layer and never be flagged. The whole point of WP-106
    safety is that a statistically-derived rule must be forced to compete
    head-to-head with an authored one.
    """

    layer = RuleLayer.MEDEXA_BUSINESS

    def __init__(self, *, include_admission: bool = False) -> None:
        self._include_admission = include_admission

    def evaluate(self, context: RuleContext, as_of: date) -> LayerResult:
        result = match_rules(context, include_admission=self._include_admission)
        return _layer_from_match(self.layer, result, as_of)


class RegulatoryLayer:
    """
    The citation layer: DHA/DHIC regulatory register — LLD pp.43-44, WP-103.

    regulatory_rule has no condition column, so nothing here is evaluated and
    nothing here can fail. The layer always reports Pass and contributes
    citations only: the deadlines, penalties and legal references a decision
    letter has to quote. Giving this layer the power to fail a case would mean
    inventing machine logic that does not exist in the source regulation.
    """

    layer = RuleLayer.REGULATORY

    def __init__(
        self, categories: Sequence[str] = (RegulatoryCategory.CLAIMS_PROCEDURE,)
    ) -> None:
        self._categories = tuple(categories)

    def evaluate(self, context: RuleContext, as_of: date) -> LayerResult:
        citations = tuple(
            RuleCitation(
                source=CitationSource.REGULATORY,
                code=regulation.key,
                outcome=RuleLayerOutcome.PASS,
                text=regulation.short_label or regulation.summary,
            )
            for regulation in RegulatoryRule.objects.filter(
                category__in=self._categories
            )
        )
        return LayerResult(
            layer=self.layer,
            outcome=RuleLayerOutcome.PASS,
            citations=citations,
        )


class BrvrLayer:
    """
    DHA eClaimLink BRVR validation register — LLD p.43, WP-102.

    Citation-only, same as RegulatoryLayer and for the same reason: brvr_rule.rule
    is the register's own prose description of a check ("Element must be present
    when Encounter.Type is 3"), and object/element name XML element paths in the
    eClaimLink schema — not facts a RuleContext carries. So this layer reports
    which register entries govern the message being prepared; they are enforced
    for real by the submission builder, where the XML those paths point at exists.

    Scoped by transaction because the register itself is scoped that way:
    `transactions` lists which eClaimLink messages each entry applies to, and
    Prior.Request — the pre-authorization message — is one of them.

    Labelled RuleLayer.REGULATORY because the enum has no BRVR member and DHA is
    the authority behind both registers. The citation still carries
    CitationSource.BRVR, so the API response distinguishes them precisely.
    """

    layer = RuleLayer.REGULATORY

    def __init__(
        self, transaction: str = EclaimTransactionType.PRIOR_REQUEST
    ) -> None:
        self._transaction = transaction

    def evaluate(self, context: RuleContext, as_of: date) -> LayerResult:
        citations = tuple(
            RuleCitation(
                source=CitationSource.BRVR,
                code=entry.ecl_vr_id,
                outcome=RuleLayerOutcome.PASS,
                text=f"{entry.object}.{entry.element}: {entry.rule}",
            )
            for entry in BrvrRule.objects.filter(
                transactions__contains=[self._transaction]
            )
        )
        return LayerResult(
            layer=self.layer,
            outcome=RuleLayerOutcome.PASS,
            citations=citations,
        )


DEFAULT_LAYERS: tuple[RuleLayerEvaluator, ...] = (
    BusinessRuleLayer(),
    RegulatoryLayer(),
    BrvrLayer(),
)


def evaluate_rules(
    context: RuleContext,
    *,
    layers: Sequence[RuleLayerEvaluator] | None = None,
    as_of: date | None = None,
) -> RuleEvaluationResult:
    """
    Group K's public entry point. One context in, one auditable verdict out.

    Every agent, serializer and Celery task in Medexa should call this and
    nothing below it. Callers that reach past it into match_rules or the ORM
    get a verdict with no citations attached, which is a decision Medexa
    cannot defend to a regulator.

    layers is injectable so an inpatient case can swap in
    BusinessRuleLayer(include_admission=True), and so tests can run one layer
    in isolation. as_of defaults to today but is explicit in the result, so a
    replay can pin it to the original decision date.
    """
    as_of = as_of or timezone.localdate()
    pipeline = DEFAULT_LAYERS if layers is None else tuple(layers)
    results = tuple(layer.evaluate(context, as_of) for layer in pipeline)

    return RuleEvaluationResult(
        outcome=combine_outcomes(result.outcome for result in results),
        as_of=as_of,
        layers=results,
    )
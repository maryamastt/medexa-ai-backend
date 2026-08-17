"""
apps/rules/matching.py

WP-105 deterministic rule matching — LLD §3.3.10, §3.5 (precedence and
escalation).

Three files meet here. selectors.py narrows Postgres down to the rules that
could apply; conditions.py decides whether each one's boolean text is true
for this situation; this file ranks the survivors by specificity, names a
winner, and deliberately refuses to name one when two equally-specific rules
disagree — the LLD's own escalation requirement.

Nothing in this file is probabilistic. An LLM may well have produced the
facts inside the RuleContext (a diagnosis code read off a clinical note, a
document checklist assembled by an extraction agent), but from the moment
those facts arrive, every step to a decision is plain deterministic code
that replays identically for the same inputs, forever. That boundary — the
model guesses the inputs, the engine decides the outcome — is the whole
reason a regulator can audit a Medexa authorization at all.
"""
from __future__ import annotations

from dataclasses import dataclass

from apps.rules.conditions import ConditionError, evaluate_condition
from apps.rules.models import AdmissionRule, Rule
from apps.rules.selectors import (
    RuleContext,
    select_candidate_admission_rules,
    select_candidate_rules,
    specificity,
)


@dataclass(frozen=True, slots=True)
class RuleMatch:
    """
    One rule that fired — its condition evaluated true for this context.
    Carries the specificity score alongside the rule so ranking, conflict
    detection and the API response all read the same number, computed once.
    """

    rule: Rule | AdmissionRule
    specificity: int

    @property
    def code(self) -> str:
        return self.rule.code

    @property
    def handling(self) -> str:
        return self.rule.handling


@dataclass(frozen=True, slots=True)
class RuleSkip:
    """
    A rule that could not be evaluated at all — malformed condition text, or
    it references a fact this context doesn't carry. Recorded rather than
    silently dropped: an unevaluable rule means this decision was reached on
    incomplete information, and whoever reads the result has to be able to
    see that it was.
    """

    code: str
    reason: str


@dataclass(frozen=True, slots=True)
class MatchResult:
    """
    Everything WP-105 produces for one context, in one immutable object.

    matches is ordered most-specific first. winner is matches[0] — unless
    conflicting is non-empty, in which case there is deliberately no winner:
    two equally-specific rules disagreed, and LLD §3.5 requires a human to
    break that tie, not a coin flip disguised as row order.
    """

    matches: tuple[RuleMatch, ...] = ()
    skipped: tuple[RuleSkip, ...] = ()
    conflicting: tuple[RuleMatch, ...] = ()

    @property
    def winner(self) -> RuleMatch | None:
        if self.conflicting or not self.matches:
            return None
        return self.matches[0]

    @property
    def needs_escalation(self) -> bool:
        return bool(self.conflicting)


def _evaluate(
    rules: list[Rule | AdmissionRule], context: RuleContext
) -> tuple[list[RuleMatch], list[RuleSkip]]:
    """
    Run every candidate's condition against the context once, sorting the
    outcomes into "fired" and "couldn't tell".

    The try/except is the safety decision of this whole file. One rule with a
    typo in its condition must not take down the authorization of an unrelated
    claim — but it must not quietly count as "passed" either, because a rule
    that silently disappears is how a payer requirement stops being enforced
    without anyone noticing. So: skip it, name it, and let MatchResult carry
    the fact that this evaluation was incomplete.
    """
    matches: list[RuleMatch] = []
    skipped: list[RuleSkip] = []
    facts = context.as_mapping()

    for rule in rules:
        try:
            fired = evaluate_condition(rule.condition, facts)
        except ConditionError as exc:
            skipped.append(RuleSkip(code=rule.code, reason=f"{type(exc).__name__}: {exc}"))
            continue
        if fired:
            matches.append(RuleMatch(rule=rule, specificity=specificity(rule)))

    return matches, skipped


def _rank(matches: list[RuleMatch]) -> list[RuleMatch]:
    """
    Most specific first, ties broken alphabetically by rule code.

    The tiebreaker is not cosmetic. Sorting on specificity alone leaves equally
    specific rules in whatever order Postgres happened to return them, which
    can differ between two runs of the identical query. Every Medexa decision
    has to replay identically years later for audit, so the ordering has to be
    total — every pair of rules has a defined winner — not merely partial.
    """
    return sorted(matches, key=lambda m: (-m.specificity, m.code))


def _find_conflicts(ranked: list[RuleMatch]) -> list[RuleMatch]:
    """
    LLD §3.5: equally specific rules that disagree go to a human.

    Only the top tier can conflict. A less specific rule losing to a more
    specific one is not a conflict — that is precedence working exactly as
    designed, and flagging it would bury the real conflicts in noise.
    """
    if not ranked:
        return []

    top = ranked[0].specificity
    tied = [match for match in ranked if match.specificity == top]

    if len(tied) < 2:
        return []
    if len({match.handling for match in tied}) < 2:
        return []
    return tied


def match_rules(context: RuleContext, *, include_admission: bool = False) -> MatchResult:
    """
    WP-105 entry point. Give it a situation, get back what applies and what
    to do — or an explicit refusal to decide.

    The four steps are deliberately separate and each is independently
    testable: narrow in SQL, evaluate conditions, rank by precedence, detect
    conflicts. include_admission is opt-in because admission rules only apply
    to inpatient workflows (LLD p.44, WP-104); pulling them into an outpatient
    pre-auth check would surface rules that were never meant to be considered.
    """
    candidates: list[Rule | AdmissionRule] = list(select_candidate_rules(context))
    if include_admission:
        candidates.extend(select_candidate_admission_rules(context))

    matches, skipped = _evaluate(candidates, context)
    ranked = _rank(matches)
    conflicting = _find_conflicts(ranked)

    return MatchResult(
        matches=tuple(ranked),
        skipped=tuple(skipped),
        conflicting=tuple(conflicting),
    )
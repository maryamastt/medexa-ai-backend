"""
apps/rules/learned.py

WP-106 learned-rule promotion — LLD §3.3.10/§3.3.11 (pp.44-45), SOW WP-66
(divergence resolution), WP-106 (learning loop).

Every other file in Group K only reads. This one writes, and it is the only
place the engine's future behaviour can change: it turns a resolved
agent-vs-human divergence into a new Rule row. A bug in matching.py produces
one wrong answer; a bug here installs a wrong rule that produces wrong answers
forever. That asymmetry is why this file is mostly gates and very little logic.

Four independent gates, none substitutable for another:

  1. Idempotency  — DivergenceResolution.created_rule already set means the
                    promotion already ran. Celery delivers at-least-once, so
                    this WILL be called twice on the same input in production.
  2. Category     — only categories flagged rules_engine_change in the
                    resolution_category TABLE may mint a rule. LLD is explicit
                    that this is a lookup table, not an enum, precisely so the
                    flag can change without a deploy.
  3. Condition    — validate_condition() statically checks the proposed text.
                    Not evaluate_condition(): that short-circuits and would
                    miss a malicious node sitting behind a false operand.
  4. Conflict     — validate_no_conflicts() refuses a rule that contradicts an
                    active one. This is what stops a statistically-derived
                    rule from quietly opposing a DHA regulation.

And the safety property that matters most: a minted rule enters as
UNDER_REVIEW, never ACTIVE. selectors.py only ever selects ACTIVE rules, so a
learned rule exists, is inspectable, and has exactly zero effect until a human
activates it. The default state for anything a machine authored is off.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from django.db import transaction

from apps.agents.models import DivergenceResolution
from apps.common.enums import RuleSource, RuleStatus
from apps.rules.conditions import ConditionError, validate_condition
from apps.rules.conflicts import validate_no_conflicts
from apps.rules.models import Rule


class PromotionError(Exception):
    """
    Base for every reason a promotion is refused. Callers that just want "did
    it work?" catch this one type; the WP-106 Celery task catches the specific
    subclasses to decide whether to retry, alert, or route to a human.
    """


class NotRulesEngineChange(PromotionError):
    """
    The resolution's category is not flagged rules_engine_change. Six of the
    eight WP-66 categories are not — a coding-data issue or a provider
    workflow problem is a real finding, but it is not a payer rule, and
    minting one from it would pollute the ruleset with noise that then has to
    be un-learned.
    """


class DraftInvalid(PromotionError):
    """
    The proposed rule itself is unusable: unparseable or unsafe condition
    text, or a code already taken for this tenant. Distinguished from
    NotRulesEngineChange because this one is fixable by editing the draft and
    retrying, whereas a wrong category means the promotion should never have
    been attempted at all.
    """


@dataclass(frozen=True, slots=True)
class LearnedRuleDraft:
    """
    The proposed rule, as data, before anything is written.

    WP-106 does not magically derive condition syntax from a reviewer's prose
    notes. A human or an LLM proposes this draft; this module is the gate that
    validates it and commits it. Keeping the proposal as an immutable
    dataclass means the whole thing can be validated, logged, shown to a
    reviewer, and diffed against what was actually stored — all before a row
    exists.

    payer is optional because it defaults to the divergence's own payer, which
    is nearly always the right scope: the disagreement happened under one
    payer's rules, so the lesson learned belongs to that payer, not to every
    payer at once.
    """

    code: str
    workflow_step: str
    scope: str
    condition: str
    handling: str
    payer: str | None = None
    effective_from: date | None = None


@dataclass(frozen=True, slots=True)
class PromotionResult:
    """
    What happened, as data rather than a bare Rule.

    `created` is the honest answer to "did this call do the work, or did it
    find the work already done?" A caller that only got a Rule back could not
    tell an idempotent replay from a fresh mint, and would log a
    rule-created event twice for one real event.
    """

    rule: Rule
    created: bool


def _build_learned_rule(
    resolution: DivergenceResolution, draft: LearnedRuleDraft, actor: str
) -> Rule:
    """
    Assemble the Rule in memory — nothing is saved here.

    Returning an unsaved instance is what lets both remaining gates run
    against the real object before it exists as a row. conflicts.py was
    written to accept exactly this (see RuleInterval.from_rule), so a rule
    that would contradict an active one never reaches the table at all,
    rather than being inserted and then deleted.

    provenance and added_from together are the lineage trail: six months on,
    "why does this rule exist?" resolves through divergence -> shadow
    comparison -> the exact case where agent and human disagreed.
    """
    divergence = resolution.divergence
    return Rule(
        tenant_id=resolution.tenant_id,
        code=draft.code,
        source=RuleSource.LEARNED,
        payer=draft.payer or divergence.payer,
        workflow_step=draft.workflow_step,
        scope=draft.scope,
        condition=draft.condition,
        handling=draft.handling,
        provenance=(
            f"WP-106 learned rule. divergence={divergence.pk} "
            f"resolution={resolution.pk} category={resolution.category_id} "
            f"agent={divergence.agent}"
        ),
        status=RuleStatus.UNDER_REVIEW,
        added_from=str(divergence.pk),
        effective_from=draft.effective_from,
        created_by=actor,
        updated_by=actor,
    )


@transaction.atomic
def promote_divergence_resolution(
    resolution: DivergenceResolution,
    draft: LearnedRuleDraft,
    *,
    actor: str = "wp106-learning-loop",
) -> PromotionResult:
    """
    Turn a resolved divergence into a quarantined learned Rule — WP-106.

    Atomic on purpose: three writes have to succeed or fail together (insert
    the rule, point the resolution at it, set its rules_engine_change flag).
    A crash between them would leave a learned rule with nothing pointing at
    it, which then looks unpromoted and gets minted a second time on retry.

    Returns rather than raises when the work was already done. An idempotent
    replay is a completely normal event under at-least-once delivery, not an
    error, and treating it as one would fill the alert channel with noise
    every time a worker restarted.
    """
    locked = (
        DivergenceResolution.objects.select_for_update(of=("self",))
        .select_related("category", "divergence")
        .get(pk=resolution.pk)
    )

    if locked.created_rule_id is not None:
        return PromotionResult(rule=locked.created_rule, created=False)

    if not locked.category.rules_engine_change:
        raise NotRulesEngineChange(
            f"category '{locked.category_id}' is not flagged rules_engine_change; "
            f"resolution {locked.pk} cannot mint a rule"
        )

    try:
        validate_condition(draft.condition)
    except ConditionError as exc:
        raise DraftInvalid(
            f"proposed condition is unusable: {type(exc).__name__}: {exc}"
        ) from exc

    if Rule.objects.filter(
        tenant_id=locked.tenant_id, code=draft.code
    ).exists():
        raise DraftInvalid(
            f"rule code '{draft.code}' already exists for this tenant"
        )

    rule = _build_learned_rule(locked, draft, actor)
    validate_no_conflicts(rule)
    rule.save()

    locked.created_rule = rule
    locked.rules_engine_change = True
    locked.save(update_fields=["created_rule", "rules_engine_change"])

    return PromotionResult(rule=rule, created=True)


@transaction.atomic
def activate_learned_rule(rule: Rule, *, actor: str) -> Rule:
    """
    The second human checkpoint: UNDER_REVIEW -> ACTIVE, WP-106.

    Conflicts are re-checked here, not just at mint time, and the reason is
    timing. At mint time the rule is inert, so a conflict is only advice. At
    activation it becomes live — and the active ruleset may have moved on in
    between, meaning a rule that was clean when minted can conflict by the
    time someone gets round to approving it. The gate has to run at the moment
    the rule actually gains power.

    Refusing to activate anything that is not UNDER_REVIEW keeps this a
    one-way door: it cannot silently resurrect a retired rule, which would be
    a way to reinstate logic that was deliberately turned off.
    """
    locked = Rule.objects.select_for_update().get(pk=rule.pk)

    if locked.status == RuleStatus.ACTIVE:
        return locked
    if locked.status != RuleStatus.UNDER_REVIEW:
        raise PromotionError(
            f"rule {locked.code} is '{locked.status}', not "
            f"'{RuleStatus.UNDER_REVIEW}'; only rules under review activate"
        )

    locked.status = RuleStatus.ACTIVE
    validate_no_conflicts(locked)
    locked.updated_by = actor
    locked.save(update_fields=["status", "updated_by", "updated_at"])
    return locked
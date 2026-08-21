"""
The SQL narrowing pass — apps/rules/selectors.py against a real database.

This is the one part of WP-105 that cannot be tested without Postgres, and the
properties it has to guarantee are the ones a pure-Python test would never
catch: that NULL means "any" in a WHERE clause the way the code assumes, that a
tenant cannot see another tenant's rules, and that retired and soft-deleted rows
are invisible to matching.

Tenant isolation is the test that matters most. selectors.py is the only place
the engine decides which rules exist for a caller, so a filter mistake here does
not produce a wrong answer — it produces one hospital's rules being applied to
another hospital's patient. Every other correctness property in Group K is
downstream of this query being right.
"""
from __future__ import annotations

from datetime import date

from django.test import TestCase

from apps.accounts.models import Tenant
from apps.common.enums import RuleStatus, WorkflowStep
from apps.common.tenancy import set_tenant_context
from apps.rules.models import Rule
from apps.rules.selectors import (
    RuleContext,
    select_candidate_rules,
    specificity,
)


class RuleContextTests(TestCase):
    """
    RuleContext is the agent-facing contract. An LLM-driven agent never writes a
    Q() filter or touches the ORM; it builds one of these and hands it over. That
    narrow, typed, immutable boundary is what makes it safe to let a
    non-deterministic caller drive a deterministic engine.
    """

    databases = ["default"]

    def test_as_mapping_merges_facts_with_payer_and_step(self):
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION,
            payer="Daman",
            facts={"age": 70, "documents": {"referral": None}},
        )
        mapping = context.as_mapping()

        self.assertEqual(mapping["age"], 70)
        self.assertEqual(mapping["payer"], "Daman")
        self.assertEqual(mapping["workflow_step"], WorkflowStep.PRE_AUTHORIZATION)

    def test_facts_default_is_not_shared_between_instances(self):
        """
        field(default_factory=dict), not default={}. A shared mutable default is
        the classic Python trap, and here it would mean one case's facts leaking
        into the next case evaluated in the same process.
        """
        first = RuleContext(workflow_step=WorkflowStep.ELIGIBILITY)
        second = RuleContext(workflow_step=WorkflowStep.ELIGIBILITY)

        self.assertEqual(first.facts, {})
        self.assertIsNot(first.facts, second.facts)

    def test_context_is_immutable(self):
        context = RuleContext(workflow_step=WorkflowStep.ELIGIBILITY)
        with self.assertRaises(Exception):
            context.payer = "Daman"

    def test_explicit_facts_win_over_nothing_being_overwritten(self):
        """
        as_mapping() writes payer and workflow_step last, so they are always the
        context's own values. A fact called "payer" cannot shadow the real payer
        and quietly redirect which rules a condition thinks apply.
        """
        context = RuleContext(
            workflow_step=WorkflowStep.PRE_AUTHORIZATION,
            payer="Daman",
            facts={"payer": "Thiqa"},
        )
        self.assertEqual(context.as_mapping()["payer"], "Daman")


class CandidateSelectionTests(TestCase):
    """
    Which rows come back for a context, and — more importantly — which do not.
    """

    databases = ["default"]

    def setUp(self):
        self.tenant = Tenant.objects.create(name="Rules Tenant A", slug="rules-a")
        self.other_tenant = Tenant.objects.create(name="Rules Tenant B", slug="rules-b")
        # RLS (§3.8.3) scopes writes to current_setting('app.tenant_id'); in a real
        # request TenantContextMiddleware sets this per request.
        set_tenant_context(self.tenant.id)

    def _rule(self, code: str, **overrides) -> Rule:
        fields = {
            "code": code,
            "workflow_step": WorkflowStep.PRE_AUTHORIZATION,
            "scope": "Lumbar MRI",
            "condition": "",
            "handling": "Docs required",
            "provenance": "test",
            "status": RuleStatus.ACTIVE,
        }
        fields.update(overrides)
        return Rule.objects.create(**fields)

    def _codes(self, context: RuleContext) -> set[str]:
        return set(select_candidate_rules(context).values_list("code", flat=True))

    def test_global_and_payer_specific_rules_both_selected(self):
        """
        NULL payer means "applies to every payer", so a Daman context must see
        both. Selecting only the exact match would silently disable every default
        rule in the system — and nothing would error, cases would just start being
        decided on fewer rules than the ruleset contains.
        """
        self._rule("GLOBAL", payer=None, tenant=None)
        self._rule("DAMAN", payer="Daman", tenant=None)
        self._rule("THIQA", payer="Thiqa", tenant=None)

        codes = self._codes(
            RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION, payer="Daman")
        )
        self.assertEqual(codes, {"GLOBAL", "DAMAN"})

    def test_tenant_isolation(self):
        """
        The most important assertion in the file. A tenant sees its own rules and
        global ones, never another tenant's.
        """
        self._rule("MINE", tenant=self.tenant)
        self._rule("GLOBAL", tenant=None)
        set_tenant_context(self.other_tenant.id)
        self._rule("THEIRS", tenant=self.other_tenant)
        set_tenant_context(self.tenant.id)

        codes = self._codes(
            RuleContext(
                workflow_step=WorkflowStep.PRE_AUTHORIZATION, tenant_id=self.tenant.id
            )
        )
        self.assertEqual(codes, {"MINE", "GLOBAL"})
        self.assertNotIn("THEIRS", codes)

    def test_non_active_rules_are_never_candidates(self):
        """
        The quarantine that makes WP-106 safe. A learned rule enters as
        UNDER_REVIEW and must have exactly zero effect until a human activates
        it — enforced here, in the query, not by remembering to filter downstream.
        """
        self._rule("ACTIVE", status=RuleStatus.ACTIVE, tenant=None)
        self._rule("REVIEW", status=RuleStatus.UNDER_REVIEW, tenant=None)
        self._rule("RETIRED", status=RuleStatus.RETIRED, tenant=None)

        codes = self._codes(RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION))
        self.assertEqual(codes, {"ACTIVE"})

    def test_soft_deleted_rules_are_excluded(self):
        """
        Soft delete keeps past decisions replayable while removing the rule from
        service. Both halves matter: the row survives, the match does not.
        """
        from django.utils import timezone

        self._rule("LIVE", tenant=None)
        self._rule("DELETED", tenant=None, deleted_at=timezone.now())

        codes = self._codes(RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION))
        self.assertEqual(codes, {"LIVE"})
        self.assertTrue(
            Rule.objects.filter(code="DELETED").exists(), "row must survive"
        )

    def test_workflow_step_is_matched_exactly(self):
        """
        NOT NULL with no wildcard: an eligibility rule must never surface in a
        pre-auth check.
        """
        self._rule("PREAUTH", workflow_step=WorkflowStep.PRE_AUTHORIZATION, tenant=None)
        self._rule("ELIG", workflow_step=WorkflowStep.ELIGIBILITY, tenant=None)

        self.assertEqual(
            self._codes(RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION)),
            {"PREAUTH"},
        )
        self.assertEqual(
            self._codes(RuleContext(workflow_step=WorkflowStep.ELIGIBILITY)), {"ELIG"}
        )

    def test_a_context_with_no_payer_still_sees_global_rules(self):
        """
        payer=None on the context side: `payer = NULL OR payer IS NULL` must not
        collapse to nothing. In SQL `x = NULL` is never true, so this only works
        because of the explicit isnull branch — worth pinning down, because the
        failure is silent and total.
        """
        self._rule("GLOBAL", payer=None, tenant=None)
        self._rule("DAMAN", payer="Daman", tenant=None)

        codes = self._codes(
            RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION, payer=None)
        )
        self.assertIn("GLOBAL", codes)

    def test_selection_is_lazy(self):
        """
        A QuerySet is returned, not a list. matching.py decides when to execute;
        selectors.py evaluating eagerly would mean a database round trip on every
        construction, including ones that are then filtered further.
        """
        from django.db.models import QuerySet

        queryset = select_candidate_rules(
            RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION)
        )
        self.assertIsInstance(queryset, QuerySet)
        self.assertFalse(queryset._result_cache, "queryset was executed eagerly")

    def test_specificity_on_persisted_rules(self):
        """
        The score must be identical for a saved row and an in-memory instance —
        conflicts.py checks unsaved rules and matching.py checks saved ones, and
        they have to agree or a rule passes review then escalates on every case.
        """
        saved = self._rule(
            "SCORED", tenant=self.tenant, payer="Daman", condition="age >= 65"
        )
        self.assertEqual(specificity(saved), 3)
        self.assertEqual(
            specificity(Rule.objects.get(pk=saved.pk)),
            3,
            "reloaded row scores the same",
        )

    def test_effective_dates_are_not_part_of_the_sql_narrowing(self):
        """
        Documents a real design boundary rather than asserting a bug. Candidate
        selection deliberately ignores effective_from/effective_to: date
        resolution happens in evaluation.py via _effective_versions(), which picks
        the RuleVersion in force on as_of. A rule row is a stable identity; its
        dated logic lives in its versions.
        """
        self._rule(
            "FUTURE",
            tenant=None,
            effective_from=date(2099, 1, 1),
            effective_to=date(2099, 12, 31),
        )
        codes = self._codes(RuleContext(workflow_step=WorkflowStep.PRE_AUTHORIZATION))
        self.assertIn("FUTURE", codes)

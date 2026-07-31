"""Tests for persist_rule_citations (Claim Room PASS/FAIL rows)."""

from django.test import TestCase
from django.urls import reverse

from apps.accounts.models import Facility, Organization
from apps.agents.models import Agent, AgentRun
from apps.claims.models import Claim, ClaimLine, Coverage, Patient, Payer
from apps.rules.citations import persist_rule_citations
from apps.rules.evaluation import evaluate_rules
from apps.rules.models import Rule, RuleCitation


class PersistRuleCitationTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Cite Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="CITEPAY", name="Cite Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="CT-1",
            first_name="A",
            last_name="B",
        )
        self.coverage = Coverage.objects.create(
            patient=self.patient,
            payer=self.payer,
            member_id="M1",
            status=Coverage.Status.ACTIVE,
        )
        self.claim = Claim.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            payer=self.payer,
            coverage=self.coverage,
            claim_number="CLM-CITE-1",
        )
        ClaimLine.objects.create(
            claim=self.claim,
            line_number=1,
            cpt_code="97110",
            icd_codes=["M25.512"],
        )
        self.agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.ELIGIBILITY,
            defaults={"name": "Eligibility", "is_active": True},
        )
        self.run = AgentRun.objects.create(
            claim=self.claim,
            agent=self.agent,
            status=AgentRun.Status.COMPLETED,
        )

    def _rule(self, **kwargs):
        defaults = dict(
            organization=self.org,
            rule_code=kwargs.pop("rule_code", "R-CITE"),
            name="Cite test",
            rule_type=Rule.RuleType.MEDEXA,
            workflow_step=Rule.WorkflowStep.ELIGIBILITY,
            action=Rule.Action.BLOCK,
            severity=Rule.Severity.HIGH,
            status=Rule.Status.ACTIVE,
            is_active=True,
            condition_json={"requires_coverage": True},
        )
        defaults.update(kwargs)
        return Rule.objects.create(**defaults)

    def test_persist_pass_and_fail(self):
        pass_rule = self._rule(rule_code="CITE-PASS")
        fail_rule = self._rule(
            rule_code="CITE-FAIL",
            condition_json={"coverage_status_in": ["expired"]},
        )
        evaluation = evaluate_rules(self.claim, [pass_rule, fail_rule])
        created = persist_rule_citations(self.run, evaluation)
        self.assertEqual(len(created), 2)
        by_code = {
            c.rule.rule_code: c
            for c in RuleCitation.objects.filter(agent_run=self.run).select_related(
                "rule"
            )
        }
        self.assertEqual(by_code["CITE-PASS"].result, RuleCitation.Result.PASS)
        self.assertEqual(by_code["CITE-FAIL"].result, RuleCitation.Result.FAIL)
        self.assertTrue(by_code["CITE-FAIL"].detail)

    def test_rerun_replaces_citations(self):
        rule = self._rule(rule_code="CITE-RERUN")
        evaluation = evaluate_rules(self.claim, [rule])
        persist_rule_citations(self.run, evaluation)
        persist_rule_citations(self.run, evaluation)
        self.assertEqual(RuleCitation.objects.filter(agent_run=self.run).count(), 1)

    def test_claim_scoped_list(self):
        rule = self._rule(rule_code="CITE-API")
        evaluation = evaluate_rules(self.claim, [rule])
        persist_rule_citations(self.run, evaluation)
        url = reverse(
            "claim-rule-citation-list", kwargs={"claim_id": self.claim.pk}
        )
        resp = self.client.get(url)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        results = data if isinstance(data, list) else data.get("results", data)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["result"], "PASS")
        self.assertEqual(results[0]["rule_code"], "CITE-API")
        self.assertEqual(results[0]["claim_id"], self.claim.pk)

    def test_eligibility_run_ssot_no_triple_write(self):
        """Outcome on check/decision; rule results only on RuleCitation; API derives ids."""
        from apps.agents.models import AgentDecision
        from apps.eligibility.models import EligibilityCheck
        from apps.eligibility.views import EligibilityCheckSerializer

        rule = self._rule(rule_code="CITE-SSOT")
        url = reverse("eligibility-run", kwargs={"claim_id": self.claim.pk})
        resp = self.client.post(url)
        self.assertEqual(resp.status_code, 201)
        body = resp.json()
        self.assertEqual(body["cited_rule_ids"], [rule.rule_id])

        check = EligibilityCheck.objects.get(pk=body["id"])
        self.assertEqual(check.cited_rule_ids, [])
        decision = AgentDecision.objects.get(agent_run=check.agent_run)
        self.assertEqual(decision.cited_rules.count(), 0)
        self.assertEqual(
            RuleCitation.objects.filter(agent_run=check.agent_run).count(), 1
        )
        self.assertEqual(
            EligibilityCheckSerializer(check).data["cited_rule_ids"], [rule.rule_id]
        )

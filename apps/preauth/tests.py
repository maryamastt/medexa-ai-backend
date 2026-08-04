"""Tests for PriorAuthPolicy precedence, aggregate action, and preauth review path."""

from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import Facility, Organization
from apps.claims.models import Claim, ClaimLine, Coverage, InboxItem, Patient, Payer, SlaPolicy
from apps.preauth.models import PreAuthRequest, PriorAuthPolicy
from apps.preauth.services import (
    derive_aggregate_action,
    lookup_prior_auth_requirement,
)
from apps.rules.evaluation import RuleEvalItem, RuleEvaluationResult
from apps.rules.models import Rule


class PriorAuthPolicyLookupTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="PA Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="PAPAY", name="PA Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="PA-1",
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
            claim_number="CLM-PA-1",
        )

    def _line(self, n, cpt):
        return ClaimLine.objects.create(
            claim=self.claim, line_number=n, cpt_code=cpt, icd_codes=[]
        )

    def test_default_required_when_no_policy(self):
        self._line(1, "97110")
        self.assertEqual(
            lookup_prior_auth_requirement(self.claim),
            PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )

    def test_not_required_only_when_all_cpts_not_required(self):
        self._line(1, "97110")
        self._line(2, "97140")
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )
        PriorAuthPolicy.objects.create(
            payer=None,
            cpt_code="97140",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )
        self.assertEqual(
            lookup_prior_auth_requirement(self.claim),
            PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )

    def test_enable_to_determine_wins_over_required(self):
        self._line(1, "97110")
        self._line(2, "97140")
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97140",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE,
        )
        self.assertEqual(
            lookup_prior_auth_requirement(self.claim),
            PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE,
        )

    def test_required_wins_over_conditional(self):
        self._line(1, "97110")
        self._line(2, "97140")
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.CONDITIONAL,
        )
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97140",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )
        self.assertEqual(
            lookup_prior_auth_requirement(self.claim),
            PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )

    def test_payer_row_beats_global(self):
        self._line(1, "97110")
        PriorAuthPolicy.objects.create(
            payer=None,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )
        self.assertEqual(
            lookup_prior_auth_requirement(self.claim),
            PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )


class AggregateActionTests(TestCase):
    def _eval(self, *, failed=None, missing=None, block=False):
        failed = failed or []
        return RuleEvaluationResult(
            evaluated=failed,
            failed=failed,
            missing_documents=list(missing or []),
            total_risk_score=10 if failed else 0,
            has_block_failure=block,
        )

    def test_not_required_policy_approves(self):
        self.assertEqual(
            derive_aggregate_action(
                None, policy=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED
            ),
            PreAuthRequest.AggregateAction.APPROVE,
        )

    def test_enable_flags(self):
        self.assertEqual(
            derive_aggregate_action(
                None, policy=PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE
            ),
            PreAuthRequest.AggregateAction.FLAG,
        )

    def test_block_on_block_action(self):
        item = RuleEvalItem(
            rule_id=1,
            rule_code="B1",
            rule_type="MEDEXA",
            source="manual",
            action=Rule.Action.BLOCK,
            severity="HIGH",
            passed=False,
            message="blocked",
            evidence={},
        )
        ev = self._eval(failed=[item], block=True)
        self.assertEqual(
            derive_aggregate_action(ev),
            PreAuthRequest.AggregateAction.BLOCK,
        )

    def test_flag_on_missing_docs(self):
        ev = self._eval(missing=["therapy_notes"])
        self.assertEqual(
            derive_aggregate_action(ev),
            PreAuthRequest.AggregateAction.FLAG,
        )

    def test_approve_when_clean(self):
        ev = self._eval()
        self.assertEqual(
            derive_aggregate_action(ev),
            PreAuthRequest.AggregateAction.APPROVE,
        )


class PreAuthRunPathTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Run Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(
            code="RUNPAY", name="Run Payer", default_sla_minutes=120
        )
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="RUN-1",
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
            claim_number="CLM-RUN-1",
            status=Claim.Status.READY_FOR_PREAUTH,
        )
        ClaimLine.objects.create(
            claim=self.claim, line_number=1, cpt_code="97110", icd_codes=[]
        )
        self.client = APIClient()

    def _run(self):
        url = reverse("preauth-run", kwargs={"claim_id": self.claim.id})
        return self.client.post(url)

    def test_not_required_short_path(self):
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )
        resp = self._run()
        self.assertEqual(resp.status_code, 201)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.APPROVED)
        self.assertFalse(
            InboxItem.objects.filter(claim=self.claim, item_type="preauth_review").exists()
        )
        pre = PreAuthRequest.objects.get(claim=self.claim)
        self.assertEqual(pre.aggregate_action, PreAuthRequest.AggregateAction.APPROVE)
        self.assertEqual(
            pre.policy_pre_auth_required,
            PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED,
        )
        self.assertEqual(pre.result, PreAuthRequest.Result.NOT_REQUIRED)
        from apps.claim_submission.models import ClaimSubmission

        sub = ClaimSubmission.objects.get(claim=self.claim)
        self.assertEqual(sub.status, ClaimSubmission.Status.READY)
        self.assertEqual(resp.data.get("submission_id"), sub.id)

    def test_enable_to_determine_review_path(self):
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE,
        )
        SlaPolicy.objects.create(
            organization=self.org,
            payer=self.payer,
            workflow_step="preauth",
            sla_minutes=90,
        )
        resp = self._run()
        self.assertEqual(resp.status_code, 201)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.PENDING_HUMAN_REVIEW)
        self.assertIsNotNone(self.claim.sla_due_at)
        inbox = InboxItem.objects.get(claim=self.claim, item_type="preauth_review")
        self.assertEqual(inbox.agent_recommendation, PreAuthRequest.AggregateAction.FLAG)
        pre = PreAuthRequest.objects.get(claim=self.claim)
        self.assertEqual(pre.aggregate_action, PreAuthRequest.AggregateAction.FLAG)
        self.assertEqual(pre.result, PreAuthRequest.Result.NEEDS_REVIEW)

    def test_default_full_path_approves_when_no_rules(self):
        resp = self._run()
        self.assertEqual(resp.status_code, 201)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.PREAUTH_DONE)
        pre = PreAuthRequest.objects.get(claim=self.claim)
        self.assertEqual(pre.aggregate_action, PreAuthRequest.AggregateAction.APPROVE)
        self.assertEqual(
            pre.policy_pre_auth_required,
            PriorAuthPolicy.PreAuthRequired.REQUIRED,
        )
        self.assertIn("top_factors", resp.data.get("approval_likelihood_detail", {}))


class AuthSubmitTrackTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Auth Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="AUTHPAY", name="Auth Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="AUTH-1",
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
            claim_number="CLM-AUTH-1",
            status=Claim.Status.READY_FOR_PREAUTH,
        )
        ClaimLine.objects.create(
            claim=self.claim, line_number=1, cpt_code="97110", icd_codes=[]
        )
        self.client = APIClient()

    def test_submit_and_approve(self):
        run = self.client.post(
            reverse("preauth-run", kwargs={"claim_id": self.claim.id})
        )
        self.assertEqual(run.status_code, 201)
        submit = self.client.post(
            reverse("preauth-submit", kwargs={"claim_id": self.claim.id})
        )
        self.assertEqual(submit.status_code, 200)
        pre = PreAuthRequest.objects.get(claim=self.claim)
        self.assertEqual(pre.auth_status, PreAuthRequest.AuthStatus.PENDING)
        self.assertTrue(pre.auth_id.startswith("STUB-AUTH-"))
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.PREAUTH_PENDING)

        patch = self.client.patch(
            reverse(
                "preauth-auth-status",
                kwargs={"claim_id": self.claim.id, "pk": pre.id},
            ),
            {"auth_status": "approved", "authorized_units": "6.00"},
            format="json",
        )
        self.assertEqual(patch.status_code, 200)
        pre.refresh_from_db()
        self.claim.refresh_from_db()
        self.assertEqual(pre.auth_status, PreAuthRequest.AuthStatus.APPROVED)
        self.assertEqual(self.claim.status, Claim.Status.PREAUTH_DONE)

    def test_denied_goes_to_review(self):
        self.client.post(reverse("preauth-run", kwargs={"claim_id": self.claim.id}))
        self.client.post(reverse("preauth-submit", kwargs={"claim_id": self.claim.id}))
        pre = PreAuthRequest.objects.get(claim=self.claim)
        resp = self.client.patch(
            reverse(
                "preauth-auth-status",
                kwargs={"claim_id": self.claim.id, "pk": pre.id},
            ),
            {"auth_status": "denied"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.PENDING_HUMAN_REVIEW)
        self.assertTrue(
            InboxItem.objects.filter(
                claim=self.claim, item_type="preauth_review", status="open"
            ).exists()
        )

    def test_inbox_list(self):
        PriorAuthPolicy.objects.create(
            payer=self.payer,
            cpt_code="97110",
            pre_auth_required=PriorAuthPolicy.PreAuthRequired.ENABLE_TO_DETERMINE,
        )
        self.client.post(reverse("preauth-run", kwargs={"claim_id": self.claim.id}))
        resp = self.client.get(reverse("inbox-list"), {"item_type": "preauth_review"})
        self.assertEqual(resp.status_code, 200)
        self.assertGreaterEqual(len(resp.data), 1)


class HumanReviewPreauthGlueTests(TestCase):
    def setUp(self):
        from apps.accounts.models import User
        from apps.agents.models import Agent, AgentDecision, AgentRun

        self.org = Organization.objects.create(name="HR Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="HRPAY", name="HR Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="HR-1",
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
            claim_number="CLM-HR-1",
            status=Claim.Status.PENDING_HUMAN_REVIEW,
        )
        self.user = User.objects.create_user(
            email="reviewer@example.com", password="x", full_name="Rev"
        )
        agent, _ = Agent.objects.get_or_create(
            agent_type=Agent.AgentType.PREAUTH,
            defaults={"name": "PA", "version": "1"},
        )
        run = AgentRun.objects.create(
            claim=self.claim, agent=agent, status=AgentRun.Status.COMPLETED
        )
        self.decision = AgentDecision.objects.create(
            agent_run=run,
            decision=AgentDecision.Decision.NEEDS_REVIEW,
            confidence_score=0.5,
        )
        InboxItem.objects.create(
            organization=self.org,
            claim=self.claim,
            item_type="preauth_review",
            title="review",
            status="open",
            tab_key="preauth",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_accept_sets_preauth_done_and_closes_inbox(self):
        from apps.agents.models import HumanReview

        resp = self.client.post(
            reverse("human-review-list", kwargs={"claim_id": self.claim.id}),
            {
                "agent_decision": self.decision.id,
                "decision": HumanReview.Decision.ACCEPT,
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.PREAUTH_DONE)
        self.assertFalse(
            InboxItem.objects.filter(
                claim=self.claim, item_type="preauth_review", status="open"
            ).exists()
        )


class SlaEscalationTests(TestCase):
    def test_escalate_overdue_inbox(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.preauth.tasks import escalate_overdue_inbox

        org = Organization.objects.create(name="SLA Org")
        item = InboxItem.objects.create(
            organization=org,
            item_type="preauth_review",
            title="late",
            status="open",
            priority="normal",
            sla_due_at=timezone.now() - timedelta(minutes=1),
        )
        result = escalate_overdue_inbox()
        item.refresh_from_db()
        self.assertEqual(result["escalated"], 1)
        self.assertEqual(item.priority, "high")

"""Minimal self-check for reconciliation match / classify / post / flag."""

from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from apps.accounts.models import Facility, Organization, User
from apps.agents.models import AgentRun
from apps.claims.models import Claim, ClaimLine, Coverage, Patient, Payer
from apps.reconciliation import mock_era
from apps.reconciliation.models import DenialHandoff, LedgerEntry, Remittance
from apps.reconciliation.services import (
    flag_variance,
    post_payment,
    resolve_variance,
    run_reconciliation,
)
from apps.rules.models import Rule


@override_settings(GROQ_API_KEY="")
class ReconciliationAgentTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Recon Test Org", city="Dubai")
        self.facility = Facility.objects.create(
            organization=self.org, name="OPD", code="T-OPD"
        )
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.user = get_user_model().objects.create_user(
            email="recon.reviewer@test.local",
            full_name="Recon Reviewer",
            password="x",
            organization=self.org,
            role=User.Role.REVIEWER,
        )
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.facility,
            mrn="MRN-RECON-1",
            first_name="Test",
            last_name="Patient",
            emirates_id="784-1990-1111111-1",
        )
        self.coverage = Coverage.objects.create(
            patient=self.patient,
            payer=self.payer,
            member_id="DAM-1",
            status=Coverage.Status.ACTIVE,
        )
        self.claim = Claim.objects.create(
            organization=self.org,
            facility=self.facility,
            patient=self.patient,
            payer=self.payer,
            coverage=self.coverage,
            claim_number="CLM-RECON-TEST-1",
            status=Claim.Status.SUBMITTED,
            total_amount=Decimal("150.00"),
        )
        ClaimLine.objects.create(
            claim=self.claim,
            line_number=1,
            cpt_code="99213",
            billed_amount=Decimal("150.00"),
            unit_price=Decimal("150.00"),
            units=Decimal("1"),
        )
        Rule.objects.create(
            rule_code="REG-DHPO-R01-TEST",
            name="zero pay needs code",
            rule_type=Rule.RuleType.REGULATORY,
            workflow_step=Rule.WorkflowStep.RECONCILIATION,
            condition_json={"requires_denial_code_on_zero_pay": True},
            action=Rule.Action.FLAG,
            severity=Rule.Severity.HIGH,
            source=Rule.Source.ECLAIMLINK,
            status=Rule.Status.ACTIVE,
            is_active=True,
        )

    def test_full_payment_then_post(self):
        payload = mock_era.era_full_payment(
            claim_number=self.claim.claim_number, payer_code="DAMAN"
        )
        result = run_reconciliation(claim=self.claim, payload=payload)
        self.assertEqual(result["decision"], "full_payment")
        rem = Remittance.objects.get(pk=result["remittance_id"])
        post_payment(rem, actor=self.user)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.RECONCILED)
        self.assertTrue(LedgerEntry.objects.filter(claim=self.claim).exists())

    def test_contractual_short_maps_reason(self):
        ClaimLine.objects.filter(claim=self.claim).update(
            cpt_code="97110", billed_amount=Decimal("450.00")
        )
        payload = mock_era.era_contractual_short(
            claim_number=self.claim.claim_number, payer_code="DAMAN"
        )
        result = run_reconciliation(claim=self.claim, payload=payload)
        self.assertEqual(result["decision"], "contractual_write_off")
        self.assertEqual(result["lines"][0]["denial_code"], "CO-45")

    def test_flag_variance_creates_handoff(self):
        ClaimLine.objects.filter(claim=self.claim).update(
            cpt_code="99214", billed_amount=Decimal("250.00")
        )
        payload = mock_era.era_genuine_underpay(
            claim_number=self.claim.claim_number, payer_code="DAMAN"
        )
        result = run_reconciliation(claim=self.claim, payload=payload)
        rem = Remittance.objects.get(pk=result["remittance_id"])
        review, handoff, _, denial_info = flag_variance(
            rem,
            variance_reason="genuine_underpayment",
            reasoning="Fee schedule says full rate due",
            reviewer=self.user,
        )
        self.assertIsNotNone(handoff)
        self.assertEqual(handoff.status, DenialHandoff.Status.CONSUMED)
        self.assertIsNotNone(denial_info)
        self.assertIn("claimId", denial_info)
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.UNDERPAID)
        self.assertIn("lines", handoff.payload)

    def test_post_payment_from_approved_claim(self):
        """Seed often leaves claims approved; settle must walk FSM to reconciled."""
        self.claim.status = Claim.Status.APPROVED
        self.claim.save(update_fields=["status"])
        ClaimLine.objects.filter(claim=self.claim).update(
            cpt_code="97110", billed_amount=Decimal("450.00")
        )
        payload = mock_era.era_contractual_short(
            claim_number=self.claim.claim_number, payer_code="DAMAN"
        )
        payload["remittance_number"] = "ERA-APPROVED-SETTLE-1"
        result = run_reconciliation(claim=self.claim, payload=payload)
        rem = Remittance.objects.get(pk=result["remittance_id"])
        flag_variance(
            rem,
            variance_reason="contractual_write_off",
            reasoning="Accept CO-45",
            reviewer=self.user,
        )
        resolve_variance(
            rem,
            outcome="recovered",
            reviewer=self.user,
            resolved_amount=rem.variance_amount,
        )
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.RECONCILED)

    @override_settings(GROQ_API_KEY="test-key", GROQ_MODEL="llama-3.3-70b-versatile")
    @patch("apps.reconciliation.services.groq_complete")
    def test_groq_persists_llm_fields(self, mock_complete):
        mock_complete.return_value = (
            '{"decision":"full_payment","confidence":0.91,'
            '"reasoning":"All lines paid in full.",'
            '"recommended_action":"Post payment to ledger"}'
        )
        payload = mock_era.era_full_payment(
            claim_number=self.claim.claim_number, payer_code="DAMAN"
        )
        payload["remittance_number"] = "ERA-GROQ-TEST-1"
        result = run_reconciliation(claim=self.claim, payload=payload)
        self.assertEqual(result["decision"], "full_payment")
        run = AgentRun.objects.get(pk=result["agent_run_id"])
        self.assertTrue(run.llm_prompt_used)
        self.assertIn("full_payment", run.llm_response_raw)
        mock_complete.assert_called_once()

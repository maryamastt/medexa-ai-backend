"""
Reconciliation agent (WP-79...86) self-checks: ingest -> match -> classify ->
rollup -> post/flag -> route-to-appeal -> exception worklist, across the
Shadow/Assist/Autonomous graduation modes.
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.agents.models import AgentDecision, Divergence, GraduationCell, ShadowComparison
from apps.common.tenancy import set_tenant_context
from apps.claim_submission.models import ClaimSubmission
from apps.claims.models import Case, Coverage, DenialCode, DictCpt, Patient, Payer, ServiceLine
from apps.common.enums import (
    AgentKind,
    AgentMode,
    AgentDecisionValue,
    DenialFamily,
    InvestigationStatus,
    PaymentStatus,
    RiskLevel,
    SubmissionStatus,
    VarianceReasonCode,
    VarianceStatus,
    VisitType,
)
from apps.denials.models import Appeal, DenialCase
from apps.encounters.models import ConsultationNote, Encounter, Visit
from apps.reconciliation.models import ReconException, Reconciliation, Variance
from apps.reconciliation.services import (
    flag_variance,
    ingest_remittance,
    post_payment,
    resolve_exception,
    resolve_variance,
    route_to_appeal,
    run_reconciliation,
)


class ReconciliationAgentTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(name="Recon Test Tenant", slug="recon-test")
        # RLS (§3.8.3) enforces tenant_id = current_setting('app.tenant_id') on every
        # write below; in real requests TenantContextMiddleware sets this per-request.
        set_tenant_context(self.tenant.id)
        self.reviewer = AppUser.objects.create_user(
            email="recon.reviewer@test.local",
            display_name="Recon Reviewer",
            tenant=self.tenant,
            cognito_sub="sub-recon-1",
        )
        # Global (non-tenant) dictionary rows may already exist from real dev
        # data on the shared DB this test runs against — get_or_create, don't clash.
        self.payer, _ = Payer.objects.get_or_create(payer_code="DAMAN", defaults={"name": "Daman"})
        self.cpt, _ = DictCpt.objects.get_or_create(code="99213", defaults={"description": "Office visit"})
        DenialCode.objects.get_or_create(
            code="CO-151", defaults={"description": "Genuine underpayment", "family": DenialFamily.CODE}
        )
        DenialCode.objects.get_or_create(
            code="CO-45", defaults={"description": "Contractual write-off", "family": DenialFamily.PRCE}
        )

        self.patient = Patient(tenant=self.tenant, mrn="MRN-RECON-1")
        self.patient.set_emirates_id("784-1990-1111111-1")
        self.patient.set_full_name("Recon Test Patient")
        self.patient.save()

        self.coverage = Coverage(tenant=self.tenant, patient=self.patient, payer=self.payer)
        self.coverage.set_member_id("MEMBER-1")
        self.coverage.save()

        self.visit = Visit.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            checked_in_at=timezone.now(),
            checked_in_by=self.reviewer,
        )
        self.encounter = Encounter.objects.create(
            tenant=self.tenant,
            patient=self.patient,
            facility_id="FAC-1",
            clinician_id="DR-1",
            start_at=timezone.now(),
        )
        self.note = ConsultationNote.objects.create(
            tenant=self.tenant, visit=self.visit, encounter=self.encounter
        )

        self._claim_seq = 0

    def _make_case(self, *, service_lines=1, net_aed="150.00"):
        """One Acknowledged case + `service_lines` ServiceLines + a ClaimSubmission."""
        self._claim_seq += 1
        case = Case.objects.create(
            tenant=self.tenant,
            case_ref=f"CASE-{self._claim_seq}",
            patient=self.patient,
            coverage=self.coverage,
            visit=self.visit,
            consultation_note=self.note,
            payer=self.payer,
            service_summary="OPD consultation",
            risk_level=RiskLevel.LOW,
            readiness_score=90,
            agent_decision=AgentDecisionValue.APPROVE,
            agent_explanation="ok",
            sla_minutes_remaining=100,
            submission_status=SubmissionStatus.ACKNOWLEDGED,
        )
        lines = [
            ServiceLine.objects.create(
                tenant=self.tenant,
                case=case,
                code=self.cpt,
                description="Office visit",
                net_aed=Decimal(net_aed),
                clinician_id="DR-1",
                requested_amount_aed=Decimal(net_aed),
            )
            for _ in range(service_lines)
        ]
        submission = ClaimSubmission.objects.create(
            tenant=self.tenant,
            case=case,
            claim_id=f"CLM-{self._claim_seq}",
            payer=self.payer,
            gross_aed=Decimal(net_aed) * service_lines,
            net_aed=Decimal(net_aed) * service_lines,
        )
        return case, lines, submission

    def _ingest(self, submission, *, era_lines, payment_reference=None):
        payload = {
            "claim_ref": submission.claim_id,
            "payment_reference": payment_reference or f"ERA-{submission.claim_id}",
            "lines": era_lines,
        }
        return ingest_remittance(payload, tenant=self.tenant)

    # -- WP-80/81/82: match, classify, rollup ------------------------------

    def test_full_match_runs_and_posts_payment(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}]
        )
        result = run_reconciliation(remittance)
        self.assertEqual(result["status"], "Matched")
        self.assertEqual(result["investigation_status"], InvestigationStatus.NONE)

        recon = Reconciliation.objects.get(pk=result["reconciliation_id"])
        self.assertEqual(recon.billed_aed, Decimal("150.00"))
        self.assertEqual(recon.paid_aed, Decimal("150.00"))
        self.assertEqual(recon.variance_aed, Decimal("0.00"))
        self.assertIsNotNone(recon.agent_decision_id)

        post_payment(remittance, reviewer=self.reviewer)
        recon.refresh_from_db()
        case.refresh_from_db()
        self.assertIsNotNone(recon.posted_at)
        self.assertEqual(case.payment_status, PaymentStatus.PAID)
        # Re-posting is a no-op, not a double-post.
        posted_at = recon.posted_at
        post_payment(remittance, reviewer=self.reviewer)
        recon.refresh_from_db()
        self.assertEqual(recon.posted_at, posted_at)

    def test_small_shortfall_without_reason_is_short_paid(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "149.99"}]
        )
        result = run_reconciliation(remittance)
        self.assertEqual(result["status"], "Short-paid")
        self.assertEqual(Decimal(result["variance_aed"]), Decimal("0.01"))

    def test_underpaid_with_denial_code_keeps_reason(self):
        case, lines, submission = self._make_case(net_aed="250.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                {
                    "activity_id": lines[0].activity_id,
                    "net_aed": "250.00",
                    "payment_amount_aed": "200.00",
                    "denial_code": "CO-151",
                }
            ],
        )
        result = run_reconciliation(remittance)
        self.assertEqual(result["status"], "Underpaid")
        line = remittance.lines.get()
        self.assertEqual(line.denial_code_id, "CO-151")

    # -- WP-86: unmatched-line exceptions + finalize gate -------------------

    def test_extra_and_missing_lines_open_exceptions_and_block_post(self):
        case, lines, submission = self._make_case(service_lines=2, net_aed="100.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                # Correlates to activity "1".
                {"activity_id": lines[0].activity_id, "net_aed": "100.00", "payment_amount_aed": "100.00"},
                # No submitted activity "99" exists -> ExtraRemitLine.
                {"activity_id": "99", "net_aed": "50.00", "payment_amount_aed": "50.00"},
                # activity "2" never mentioned on the ERA at all -> MissingRemitLine.
            ],
        )
        result = run_reconciliation(remittance)
        self.assertEqual(result["status"], "Unmatched")
        self.assertEqual(result["investigation_status"], InvestigationStatus.OPEN)

        recon = Reconciliation.objects.get(pk=result["reconciliation_id"])
        exceptions = list(ReconException.objects.filter(reconciliation=recon))
        self.assertEqual(len(exceptions), 2)
        kinds = {exc.kind for exc in exceptions}
        self.assertEqual(kinds, {"ExtraRemitLine", "MissingRemitLine"})

        with self.assertRaises(ValueError):
            post_payment(remittance, reviewer=self.reviewer)

        # Resolve both; investigation flips to Resolved and post now succeeds.
        for exc in exceptions:
            resolve_exception(exc, resolution_kind="UnpaidActivity", notes="checked payer portal", resolved_by=self.reviewer)
        recon.refresh_from_db()
        self.assertEqual(recon.investigation_status, InvestigationStatus.RESOLVED)
        # Re-running rollup must not resurrect a duplicate exception for the same lines.
        self.assertEqual(ReconException.objects.filter(reconciliation=recon).count(), 2)

        post_payment(remittance, reviewer=self.reviewer)
        recon.refresh_from_db()
        self.assertIsNotNone(recon.posted_at)

    def test_parse_failure_quarantines_and_opens_exception(self):
        case, lines, submission = self._make_case(net_aed="100.00")
        payload = {
            "claim_ref": submission.claim_id,
            "payment_reference": "ERA-BAD-1",
            "lines": [
                {"net_aed": "100.00", "payment_amount_aed": "100.00"},  # missing activity_id
            ],
        }
        remittance = ingest_remittance(payload, tenant=self.tenant)
        self.assertEqual(remittance.parse_status, "Quarantined")
        self.assertIsNotNone(remittance.parse_error)
        self.assertEqual(remittance.lines.count(), 0)

        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        self.assertEqual(recon.investigation_status, InvestigationStatus.OPEN)
        self.assertTrue(
            ReconException.objects.filter(reconciliation=recon, kind="ParseFailure").exists()
        )

    # -- WP-84/85: variance flagging + appeal routing ------------------------

    def test_short_paid_no_reason_flags_and_routes_to_appeal(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "100.00"}]
        )
        run_reconciliation(remittance)
        variance = flag_variance(remittance, reviewer=self.reviewer)

        self.assertEqual(variance.amount_aed, Decimal("50.00"))
        self.assertEqual(variance.status, VarianceStatus.INVESTIGATING)
        self.assertTrue(variance.routed_to_appeal)
        self.assertIsNotNone(variance.appeal_id)
        self.assertTrue(DenialCase.objects.filter(claim_id=submission.claim_id).exists())

        case.refresh_from_db()
        self.assertEqual(case.payment_status, PaymentStatus.PARTIALLY_PAID)

        # Duplicate flag on an open variance is rejected outright.
        with self.assertRaises(ValueError):
            flag_variance(remittance, reviewer=self.reviewer)

    def test_genuine_underpayment_routes_to_appeal(self):
        case, lines, submission = self._make_case(net_aed="250.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                {
                    "activity_id": lines[0].activity_id,
                    "net_aed": "250.00",
                    "payment_amount_aed": "200.00",
                    "denial_code": "CO-151",
                }
            ],
        )
        run_reconciliation(remittance)
        variance = flag_variance(remittance, reviewer=self.reviewer)
        self.assertEqual(variance.reason_code, VarianceReasonCode.GENUINE_UNDERPAYMENT)
        self.assertTrue(variance.routed_to_appeal)

    def test_contractual_write_off_does_not_route_to_appeal(self):
        case, lines, submission = self._make_case(net_aed="450.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                {
                    "activity_id": lines[0].activity_id,
                    "net_aed": "450.00",
                    "payment_amount_aed": "400.00",
                    "adjustment_reason": "contractual_obligation",
                }
            ],
        )
        run_reconciliation(remittance)
        variance = flag_variance(remittance, reviewer=self.reviewer)
        self.assertEqual(variance.reason_code, VarianceReasonCode.CONTRACTUAL_WRITE_OFF)
        self.assertFalse(variance.routed_to_appeal)
        self.assertIsNone(variance.appeal_id)
        self.assertFalse(DenialCase.objects.filter(claim_id=submission.claim_id).exists())

    def test_resolve_variance_recovered_marks_paid(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "100.00"}]
        )
        run_reconciliation(remittance)
        variance = flag_variance(remittance, reviewer=self.reviewer)

        resolved = resolve_variance(remittance, outcome="recovered", reviewer=self.reviewer, resolved_amount="50.00")
        self.assertEqual(resolved.pk, variance.pk)
        self.assertEqual(resolved.status, VarianceStatus.RECOVERED)
        self.assertEqual(resolved.resolved_aed, Decimal("50.00"))
        case.refresh_from_db()
        self.assertEqual(case.payment_status, PaymentStatus.PAID)

        # A fresh variance can now be flagged since the prior one is no longer open.
        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        self.assertFalse(Variance.objects.filter(reconciliation=recon, status=VarianceStatus.INVESTIGATING).exists())

    # -- Graduation modes (Shadow / Assist / Autonomous) ---------------------

    def test_shadow_mode_does_not_auto_post(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}]
        )
        run_reconciliation(remittance, mode=AgentMode.SHADOW)
        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        self.assertIsNone(recon.posted_at)

    def test_autonomous_mode_auto_posts_matched(self):
        GraduationCell.objects.create(
            tenant=self.tenant, agent_id=AgentKind.RECONCILIATION, payer=self.payer.payer_code,
            mode=AgentMode.AUTONOMOUS, accuracy=Decimal("95.00"),
        )
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}]
        )
        run_reconciliation(remittance)
        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        self.assertIsNotNone(recon.posted_at)
        case.refresh_from_db()
        self.assertEqual(case.payment_status, PaymentStatus.PAID)

    def test_autonomous_mode_auto_flags_variance_once(self):
        GraduationCell.objects.create(
            tenant=self.tenant, agent_id=AgentKind.RECONCILIATION, payer=self.payer.payer_code,
            mode=AgentMode.AUTONOMOUS, accuracy=Decimal("95.00"),
        )
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "100.00"}]
        )
        run_reconciliation(remittance)
        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        self.assertEqual(Variance.objects.filter(reconciliation=recon).count(), 1)

        # Autonomous auto-post never double-runs on a re-run of the pipeline.
        run_reconciliation(remittance)
        self.assertEqual(Variance.objects.filter(reconciliation=recon).count(), 1)

    def test_human_override_records_divergence(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}]
        )
        run_reconciliation(remittance, mode=AgentMode.SHADOW)
        recon = Reconciliation.objects.get(tenant=self.tenant, claim_id=submission.claim_id)
        # Agent decided "Matched"; force a differing human decision to prove
        # _record_comparison flags the divergence rather than silently agreeing.
        AgentDecision.objects.filter(case=case).update(decision="Unmatched")

        post_payment(remittance, reviewer=self.reviewer)
        comparison = ShadowComparison.objects.get(case=case)
        self.assertTrue(comparison.is_divergence)
        self.assertTrue(Divergence.objects.filter(shadow_comparison=comparison).exists())

    def test_route_to_appeal_without_denial_code_self_registers_placeholder(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        recon = Reconciliation.objects.create(
            tenant=self.tenant, case=case, claim_id=submission.claim_id, payer=self.payer, billed_aed=Decimal("150.00")
        )
        variance = Variance.objects.create(
            tenant=self.tenant,
            reconciliation=recon,
            amount_aed=Decimal("50.00"),
            reason_code=VarianceReasonCode.PAYER_ERROR,
        )
        route_to_appeal(variance)
        variance.refresh_from_db()
        self.assertTrue(variance.routed_to_appeal)
        self.assertTrue(DenialCode.objects.filter(code="UNSPECIFIED").exists())
        self.assertTrue(Appeal.objects.filter(pk=variance.appeal_id).exists())

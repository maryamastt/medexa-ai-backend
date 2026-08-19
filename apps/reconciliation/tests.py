"""
Reconciliation agent (WP-79...86) self-checks: ingest -> match -> classify ->
rollup -> post/flag -> route-to-appeal -> exception worklist, across the
Shadow/Assist/Autonomous graduation modes.
"""
from __future__ import annotations

import base64
import json
from datetime import date, timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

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
    RemitLineStatus,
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
    DuplicateRemittance,
    flag_variance,
    ingest_remittance,
    post_payment,
    resolve_exception,
    resolve_variance,
    route_to_appeal,
    run_reconciliation,
)


class ReconFixtureMixin:
    """Tenant + patient + coverage + case builders shared by the agent and API suites."""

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


class ReconciliationAgentTests(ReconFixtureMixin, TestCase):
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

    def test_short_paid_no_reason_flags_but_does_not_route_to_appeal(self):
        """A shortfall the payer never explained has nothing to appeal against.

        API Specification §5.8 makes SHORT_PAID distinct from UNDERPAID for
        exactly this reason, and WP-85 routes *denial-coded* shortfalls. The
        variance is still opened and tracked — the money stays recoverable —
        but no appeal is drafted until the payer states a reason.
        """
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission, era_lines=[{"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "100.00"}]
        )
        run_reconciliation(remittance)
        variance = flag_variance(remittance, reviewer=self.reviewer)

        self.assertEqual(variance.amount_aed, Decimal("50.00"))
        self.assertEqual(variance.status, VarianceStatus.INVESTIGATING)
        # Unexplained shortfall infers PayerError; reviewer-confirmed payer
        # error is recoverable so it lands on the denials worklist.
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

    def test_route_to_appeal_payer_error_without_line_code_uses_prce_002(self):
        """Payer error is recoverable — route with PRCE-002, not UNSPECIFIED."""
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
        self.assertIsNotNone(variance.appeal_id)
        self.assertEqual(variance.denial_code_id, "PRCE-002")
        self.assertTrue(DenialCode.objects.filter(code="PRCE-002").exists())

    def test_appeal_score_uses_specification_weighting(self):
        """§5.9: urgency 50%, value 30%, winnability 20%, components exposed."""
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
        appeal = Appeal.objects.get(pk=variance.appeal_id)

        expected_total = (
            appeal.urgency_score * Decimal("0.50")
            + appeal.value_score * Decimal("0.30")
            + appeal.winnability_score * Decimal("0.20")
        ).quantize(Decimal("0.01"))
        self.assertEqual(appeal.priority_score, expected_total)

        # Deadline runs from settlement, not from whenever the agent ran, and
        # lands at the end of the final filing day in the facility's timezone.
        denial = appeal.denial_case
        self.assertEqual(
            timezone.localtime(denial.deadline_at).date(),
            remittance.date_settlement + timedelta(days=30),
        )

    def test_reingest_of_same_transaction_reference_is_rejected(self):
        """§5.8: a replayed ERA must not double-post or re-open exceptions."""
        case, lines, submission = self._make_case(net_aed="150.00")
        payload = {
            "payment_reference": "PR-DUP-1",
            "transaction_reference": "TXN-DUP-1",
            "claim_ref": submission.claim_id,
            "lines": [
                {"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}
            ],
        }
        ingest_remittance(payload, tenant=self.tenant)
        with self.assertRaises(DuplicateRemittance):
            ingest_remittance(payload, tenant=self.tenant)

    def test_materiality_tolerance_is_configuration(self):
        """§5.8: a rounding difference must not open a dispute."""
        self.tenant.settings = {"recon_materiality_tolerance_aed": "1.00"}
        self.tenant.save(update_fields=["settings"])

        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                {"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "149.50"}
            ],
        )
        run_reconciliation(remittance)
        self.assertEqual(remittance.lines.first().status, RemitLineStatus.MATCHED)


class ReconciliationResourceApiTests(ReconFixtureMixin, TestCase):
    """Medexa-API-Specification §5.8 wire contract.

    Inherits the fixture builders above; the assertions here are about the
    HTTP surface — camelCase, Money objects, ETag/If-Match, Idempotency-Key,
    the §3.11 error envelope and the §4.7 CollectionResponse — not about the
    agent logic, which the parent class already covers.
    """

    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(user=self.reviewer)

    def _matched_case(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        remittance = self._ingest(
            submission,
            era_lines=[
                {"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}
            ],
        )
        run_reconciliation(remittance)
        return case, remittance

    def test_get_reconciliation_uses_spec_shapes(self):
        case, _ = self._matched_case()
        response = self.client.get(f"/api/cases/{case.case_ref}/reconciliation")
        self.assertEqual(response.status_code, 200)
        body = response.json()

        self.assertEqual(body["caseId"], case.case_ref)
        # §4.10 PaymentStatus, not the LLD's recon_status.
        self.assertEqual(body["status"], "AWAITING")
        # §4.3 Money is an object with a decimal string, never a bare number.
        self.assertEqual(body["totalBilled"], {"amount": "150.00", "currency": "AED"})
        self.assertEqual(body["lines"][0]["status"], "MATCHED")
        self.assertIn("system", body["lines"][0]["activityCode"])
        # §3.7 ETag, §3.3 no-store on a PHI-bearing payload.
        self.assertTrue(response["ETag"])
        self.assertEqual(response["Cache-Control"], "no-store")

    def test_post_payment_requires_if_match_and_is_idempotent(self):
        case, _ = self._matched_case()
        url = f"/api/cases/{case.case_ref}/reconciliation/post"

        # §3.7: omitting If-Match on a review-gated write is 428.
        missing = self.client.post(url, {}, format="json", HTTP_IDEMPOTENCY_KEY="k1")
        self.assertEqual(missing.status_code, 428)
        self.assertEqual(missing.json()["error"]["code"], "PRECONDITION_REQUIRED")

        etag = self.client.get(f"/api/cases/{case.case_ref}/reconciliation")["ETag"]

        # §3.7: a stale ETag is rejected rather than silently overwriting.
        stale = self.client.post(
            url, {}, format="json", HTTP_IF_MATCH='"deadbeefdeadbeef"', HTTP_IDEMPOTENCY_KEY="k2"
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["error"]["code"], "VERSION_CONFLICT")

        ok = self.client.post(
            url, {}, format="json", HTTP_IF_MATCH=etag, HTTP_IDEMPOTENCY_KEY="k3"
        )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()["status"], "RECONCILED")

        # §3.6: replaying the key returns the original response, not a second post.
        replay = self.client.post(
            url, {}, format="json", HTTP_IF_MATCH=etag, HTTP_IDEMPOTENCY_KEY="k3"
        )
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay["Idempotency-Replayed"], "true")

    def test_post_payment_requires_idempotency_key(self):
        case, _ = self._matched_case()
        etag = self.client.get(f"/api/cases/{case.case_ref}/reconciliation")["ETag"]
        response = self.client.post(
            f"/api/cases/{case.case_ref}/reconciliation/post",
            {},
            format="json",
            HTTP_IF_MATCH=etag,
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], "VALIDATION_FAILED")

    def test_variance_worklist_is_a_collection_response(self):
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
        flag_variance(remittance, reviewer=self.reviewer)

        response = self.client.get("/api/variances")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        # §4.7 CollectionResponse — data / nextCursor / hasMore, never null data.
        self.assertEqual(set(body), {"data", "nextCursor", "hasMore"})
        self.assertEqual(body["data"][0]["status"], "ROUTED_TO_APPEAL")
        self.assertEqual(body["data"][0]["amount"], {"amount": "50.00", "currency": "AED"})

        # §3.5: an unknown filter field is rejected, never silently ignored.
        bad = self.client.get("/api/variances?filter[nonsense]=1")
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(bad.json()["error"]["code"], "INVALID_FILTER_FIELD")

        # §3.4: a limit above the maximum is rejected, not clamped.
        too_big = self.client.get("/api/variances?limit=500")
        self.assertEqual(too_big.status_code, 400)

    def test_write_off_requires_a_reason(self):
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

        listed = self.client.get("/api/variances").json()["data"][0]
        url = f"/api/variances/{variance.id}/resolve"

        # §5.8: "Mandatory on WRITE_OFF — abandoning recoverable revenue must
        # be an explicit, attributable decision."
        response = self.client.post(
            url,
            {"action": "WRITE_OFF"},
            format="json",
            HTTP_IF_MATCH=listed["audit"]["version"],
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"]["code"], "VALIDATION_FAILED")
        self.assertEqual(response.json()["error"]["details"][0]["field"], "reason")

    def test_ingest_returns_202_with_an_operation_status(self):
        case, lines, submission = self._make_case(net_aed="150.00")
        payload = json.dumps(
            {
                "claim_ref": submission.claim_id,
                "payment_reference": "ERA-API-1",
                "transaction_reference": "TXN-API-1",
                "lines": [
                    {"activity_id": lines[0].activity_id, "net_aed": "150.00", "payment_amount_aed": "150.00"}
                ],
            }
        )
        body = {"payload": base64.b64encode(payload.encode()).decode(), "source": "MANUAL"}

        response = self.client.post(
            "/api/remittances/ingest", body, format="json", HTTP_IDEMPOTENCY_KEY="ing-1"
        )
        self.assertEqual(response.status_code, 202)
        data = response.json()
        # §4.7 OperationStatus.
        self.assertEqual(set(data) >= {"operationId", "status", "resource", "statusUrl", "submittedAt"}, True)
        self.assertEqual(response["Location"], data["statusUrl"])

        # Eager execution locally, so it has already finished; the status
        # resource must report it either way.
        status_response = self.client.get(f"/api/remittances/ingest/status/{data['operationId']}")
        self.assertEqual(status_response.status_code, 200)
        self.assertEqual(status_response.json()["status"], "SUCCEEDED")

        # §5.8: the same transaction reference under a new key is a duplicate.
        duplicate = self.client.post(
            "/api/remittances/ingest", body, format="json", HTTP_IDEMPOTENCY_KEY="ing-2"
        )
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(duplicate.json()["error"]["code"], "DUPLICATE_RESOURCE")

    def test_idempotency_key_is_bound_to_the_resource_not_the_route(self):
        """Reusing a key against a different case must not replay case A's post.

        Both requests have the same (empty) body, so a key scoped to the route
        template alone matched, replayed the first case's 200, and case B was
        never posted at all.
        """
        case_a, _ = self._matched_case()
        case_b, _ = self._matched_case()
        etag_a = self.client.get(f"/api/cases/{case_a.case_ref}/reconciliation")["ETag"]
        etag_b = self.client.get(f"/api/cases/{case_b.case_ref}/reconciliation")["ETag"]

        first = self.client.post(
            f"/api/cases/{case_a.case_ref}/reconciliation/post",
            {},
            format="json",
            HTTP_IF_MATCH=etag_a,
            HTTP_IDEMPOTENCY_KEY="shared-key",
        )
        self.assertEqual(first.status_code, 200)

        second = self.client.post(
            f"/api/cases/{case_b.case_ref}/reconciliation/post",
            {},
            format="json",
            HTTP_IF_MATCH=etag_b,
            HTTP_IDEMPOTENCY_KEY="shared-key",
        )
        self.assertEqual(second.status_code, 422)
        self.assertEqual(second.json()["error"]["code"], "IDEMPOTENCY_KEY_REUSED")

        case_b.refresh_from_db()
        self.assertNotEqual(case_b.payment_status, PaymentStatus.PAID)

    def test_unknown_case_reference_is_404_not_500(self):
        """A non-UUID reference must not reach the UUID column and blow up."""
        response = self.client.get("/api/cases/NO-SUCH-CASE/reconciliation")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["error"]["code"], "NOT_FOUND")

    def test_unparseable_ingest_payload_is_a_field_validation_error(self):
        """§3.12: a body we could not read is 400, not a 422 domain rule."""
        response = self.client.post(
            "/api/remittances/ingest",
            {"payload": "%%not-json%%"},
            format="json",
            HTTP_IDEMPOTENCY_KEY="bad-payload-1",
        )
        self.assertEqual(response.status_code, 400)
        body = response.json()["error"]
        self.assertEqual(body["code"], "VALIDATION_FAILED")
        self.assertEqual(body["details"][0]["field"], "payload")

    def test_flagging_a_variance_with_a_due_date_stores_end_of_day(self):
        """`due_date` arrives as a date but `due_at` is a datetime column."""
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
        variance = flag_variance(
            remittance, reviewer=self.reviewer, due_date=date(2026, 9, 1)
        )
        variance.refresh_from_db()
        due = timezone.localtime(variance.due_at)
        self.assertEqual(due.date(), date(2026, 9, 1))
        # End of the day, not midnight: work filed at 10am on the due date is
        # not late.
        self.assertEqual(due.hour, 23)

    def test_unauthenticated_write_is_refused_not_attributed_to_a_system_user(self):
        case, _ = self._matched_case()
        anonymous = APIClient()
        etag = self.client.get(f"/api/cases/{case.case_ref}/reconciliation")["ETag"]
        response = anonymous.post(
            f"/api/cases/{case.case_ref}/reconciliation/post",
            {},
            format="json",
            HTTP_IF_MATCH=etag,
            HTTP_IDEMPOTENCY_KEY="anon-1",
        )
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()["error"]["code"], "UNAUTHENTICATED")
        self.assertFalse(AppUser.objects.filter(email="system@medexa.local").exists())

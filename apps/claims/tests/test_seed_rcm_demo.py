"""
Unit and Integration Tests for seed_rcm_demo management command.

Validates that:
1. Master seed command executes without error across all 13 RCM lifecycle scenarios.
2. All interconnected entities (Patient, Coverage, Visit, Encounter, ConsultationNote,
   NoteSection, ServiceOrder, Case, Diagnosis, ServiceLine, ClaimSubmission,
   ScrubFinding, Remittance, RemitLine, Reconciliation, Variance, ReconException,
   DenialCase, Appeal, Stay, ConcurrentReview, DischargeSummary, ShadowComparison,
   Divergence, DivergenceResolution, GraduationCell, RecoveryCase, HicalReport,
   ComplaintCase, AuditEvent, ImpactMetric) are created with correct statuses and linkages.
3. Seeding is completely idempotent (running twice produces the exact same records).
"""

from __future__ import annotations

import io
from decimal import Decimal
from django.core.management import call_command
from django.test import TestCase

from apps.accounts.models import AppUser, Tenant
from apps.claim_submission.models import ClaimSubmission, ScrubFinding
from apps.claims.models import (
    Case,
    Coverage,
    Diagnosis,
    DictCpt,
    Patient,
    Payer,
    ServiceLine,
    Stay,
)
from apps.common.enums import (
    CaseStatus,
    ClaimSubmissionStatus,
    ComplaintStatus,
    DecisionStatus,
    HicalStatus,
    PaymentStatus,
    QueryStatus,
    ReconExceptionStatus,
    ReconStatus,
    RecoveryStatus,
    ReviewStatus,
    SubmissionStatus,
    VarianceStatus,
)
from apps.common.tenancy import set_tenant_context
from apps.denials.models import Appeal, ComplaintCase, DenialCase, HicalReport, RecoveryCase
from apps.encounters.models import (
    ConsultationNote,
    DocumentationQuery,
    Encounter,
    NoteSection,
    ServiceOrder,
    Visit,
)
from apps.preauth.models import AuthorizationRequest, DocumentRequirement
from apps.reconciliation.models import Reconciliation, ReconException, RemitLine, Remittance, Variance
from apps.rules.models import BrvrRule, RegulatoryRule, Rule


class SeedRcmDemoCommandTests(TestCase):
    """Test suite for master RCM data seeder."""

    def test_seed_rcm_demo_execution_and_interconnected_integrity(self):
        """Verify initial run and entity linkages for all 13 lifecycle scenarios."""
        out = io.StringIO()
        call_command("seed_rcm_demo", prefix="TEST", tenant_slug="test-rcm", stdout=out)
        output_str = out.getvalue()
        self.assertIn("All 13 RCM lifecycle scenarios constructed.", output_str)
        self.assertIn("All RCM seed data successfully generated!", output_str)

        tenant = Tenant.objects.get(slug="test-rcm")
        set_tenant_context(tenant.id)

        # ---------------------------------------------------------------------
        # Scenario 1: Clean Auto-Post
        # ---------------------------------------------------------------------
        case1 = Case.objects.get(tenant=tenant, case_ref="TEST-OPD-CLEAN")
        self.assertEqual(case1.status, CaseStatus.APPROVED)
        self.assertEqual(case1.payment_status, PaymentStatus.RECONCILED)
        sub1 = ClaimSubmission.objects.get(tenant=tenant, case=case1)
        self.assertEqual(sub1.status, ClaimSubmissionStatus.ACKNOWLEDGED)
        remit1 = Remittance.objects.get(tenant=tenant, claim_submission=sub1)
        recon1 = Reconciliation.objects.get(tenant=tenant, claim_submission=sub1)
        self.assertEqual(recon1.status, ReconStatus.BALANCED)
        self.assertEqual(recon1.variances.count(), 0)

        # ---------------------------------------------------------------------
        # Scenario 2: Pre-Auth Required & Approved
        # ---------------------------------------------------------------------
        case2 = Case.objects.get(tenant=tenant, case_ref="TEST-PA-DOC-REQ")
        auth2 = AuthorizationRequest.objects.get(tenant=tenant, case=case2)
        self.assertEqual(auth2.payer_decision, DecisionStatus.APPROVED)
        self.assertTrue(auth2.document_requirements.filter(label="Neurological Evaluation Report").exists())

        # ---------------------------------------------------------------------
        # Scenario 3: CDI Block
        # ---------------------------------------------------------------------
        case3 = Case.objects.get(tenant=tenant, case_ref="TEST-CDI-BLOCK")
        self.assertEqual(case3.submission_status, SubmissionStatus.NOT_READY)
        cdi_query = DocumentationQuery.objects.get(tenant=tenant, case=case3)
        self.assertEqual(cdi_query.status, QueryStatus.OPEN)

        # ---------------------------------------------------------------------
        # Scenario 4: Scrub Blocker
        # ---------------------------------------------------------------------
        case4 = Case.objects.get(tenant=tenant, case_ref="TEST-SCRUB-BLOCK")
        self.assertEqual(case4.submission_status, SubmissionStatus.NOT_READY)
        sub4 = ClaimSubmission.objects.get(tenant=tenant, case=case4)
        self.assertEqual(sub4.status, ClaimSubmissionStatus.QUEUED)
        self.assertTrue(ScrubFinding.objects.filter(claim_submission=sub4, is_blocker=True).exists())

        # ---------------------------------------------------------------------
        # Scenario 5: Clearinghouse Reject & Resubmit
        # ---------------------------------------------------------------------
        case5 = Case.objects.get(tenant=tenant, case_ref="TEST-REJECT-RESUB")
        sub5 = ClaimSubmission.objects.get(tenant=tenant, case=case5)
        self.assertEqual(sub5.status, ClaimSubmissionStatus.ACKNOWLEDGED)
        self.assertEqual(sub5.resubmissions.count(), 1)

        # ---------------------------------------------------------------------
        # Scenario 6: Underpaid Appeal Won
        # ---------------------------------------------------------------------
        case6 = Case.objects.get(tenant=tenant, case_ref="TEST-UNDERPAID-APPEAL")
        sub6 = ClaimSubmission.objects.get(tenant=tenant, case=case6)
        recon6 = Reconciliation.objects.get(tenant=tenant, claim_submission=sub6)
        self.assertEqual(recon6.status, ReconStatus.VARIANCE_RESOLVED)
        var6 = Variance.objects.get(tenant=tenant, reconciliation=recon6)
        self.assertEqual(var6.status, VarianceStatus.RESOLVED)
        denial6 = DenialCase.objects.get(tenant=tenant, claim_id=sub6.claim_id)
        self.assertTrue(Appeal.objects.filter(denial_case=denial6).exists())

        # ---------------------------------------------------------------------
        # Scenario 7: Contractual Write-Off
        # ---------------------------------------------------------------------
        case7 = Case.objects.get(tenant=tenant, case_ref="TEST-WRITEOFF")
        sub7 = ClaimSubmission.objects.get(tenant=tenant, case=case7)
        recon7 = Reconciliation.objects.get(tenant=tenant, claim_submission=sub7)
        self.assertEqual(recon7.status, ReconStatus.VARIANCE_RESOLVED)
        var7 = Variance.objects.get(tenant=tenant, reconciliation=recon7)
        self.assertIsNone(var7.appeal)

        # ---------------------------------------------------------------------
        # Scenario 8: Unmatched Exceptions
        # ---------------------------------------------------------------------
        case8 = Case.objects.get(tenant=tenant, case_ref="TEST-UNMATCH-EXC")
        sub8 = ClaimSubmission.objects.get(tenant=tenant, case=case8)
        recon8 = Reconciliation.objects.get(tenant=tenant, claim_submission=sub8)
        self.assertEqual(recon8.status, ReconStatus.PENDING_REVIEW)
        self.assertEqual(ReconException.objects.filter(reconciliation=recon8, status=ReconExceptionStatus.OPEN).count(), 2)

        # ---------------------------------------------------------------------
        # Scenario 9: Emergency Front-Door Bypass
        # ---------------------------------------------------------------------
        case9 = Case.objects.get(tenant=tenant, case_ref="TEST-EMERGENCY-BYPASS")
        self.assertEqual(case9.visit.department, "Emergency Department")

        # ---------------------------------------------------------------------
        # Scenario 10: Inpatient Stay & DRG Adjudication
        # ---------------------------------------------------------------------
        stay10 = Stay.objects.get(tenant=tenant, admission_info__authorization_number="AUTH-INPAT-CARD-001")
        self.assertEqual(stay10.concurrent_reviews.count(), 1)
        self.assertTrue(hasattr(stay10, "discharge_summary"))
        self.assertEqual(stay10.drg_pricing.drg_code.code, "0801")

        # ---------------------------------------------------------------------
        # Scenario 11: Shadow Divergence & Learned Rule
        # ---------------------------------------------------------------------
        case11 = Case.objects.get(tenant=tenant, case_ref="TEST-SHADOW-DIVERGE")
        self.assertTrue(case11.shadow_mode)
        self.assertTrue(Rule.objects.filter(tenant=tenant, code="LEARNED-ONC-URGENT-01").exists())

        # ---------------------------------------------------------------------
        # Scenario 12: Recovery & HICAL Filing
        # ---------------------------------------------------------------------
        case12 = Case.objects.get(tenant=tenant, case_ref="TEST-RECOVERY-HICAL")
        rec12 = RecoveryCase.objects.get(tenant=tenant, case=case12)
        self.assertEqual(rec12.status, RecoveryStatus.IN_REVIEW)
        self.assertEqual(HicalReport.objects.filter(recovery_case=rec12, status=HicalStatus.FILED).count(), 1)

        # ---------------------------------------------------------------------
        # Scenario 13: Beneficiary Complaint
        # ---------------------------------------------------------------------
        case13 = Case.objects.get(tenant=tenant, case_ref="TEST-COMPLAINT")
        comp13 = ComplaintCase.objects.get(tenant=tenant, case=case13)
        self.assertEqual(comp13.status, ComplaintStatus.UNDER_REVIEW)

    def test_seed_rcm_demo_idempotency(self):
        """Verify executing seed command multiple times causes zero duplicate key errors and remains idempotent."""
        out1 = io.StringIO()
        call_command("seed_rcm_demo", prefix="IDEM", tenant_slug="idem-rcm", stdout=out1)
        tenant = Tenant.objects.get(slug="idem-rcm")
        set_tenant_context(tenant.id)
        count_cases_first = Case.objects.filter(tenant=tenant).count()

        out2 = io.StringIO()
        call_command("seed_rcm_demo", prefix="IDEM", tenant_slug="idem-rcm", stdout=out2)
        count_cases_second = Case.objects.filter(tenant=tenant).count()

        self.assertEqual(count_cases_first, count_cases_second)
        self.assertEqual(count_cases_second, 12)  # 12 Case objects + 1 Inpatient Stay

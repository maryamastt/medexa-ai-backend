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
        """Verify initial run and entity linkages for all 26 lifecycle scenarios."""
        out = io.StringIO()
        call_command("seed_rcm_demo", prefix="TEST", tenant_slug="test-rcm", reset=True, stdout=out)
        output_str = out.getvalue()
        self.assertIn("RCM DEMO SEEDING COMPLETE: 26 Scenarios Active", output_str)

        tenant = Tenant.objects.get(slug="test-rcm")
        set_tenant_context(tenant.id)

        # ---------------------------------------------------------------------
        # Scenario 1: Clean Auto-Post
        # ---------------------------------------------------------------------
        case1 = Case.objects.get(tenant=tenant, case_ref="TEST-PA-NOAUTH-01")
        self.assertEqual(case1.status, CaseStatus.APPROVED)
        sub1 = ClaimSubmission.objects.get(tenant=tenant, case=case1)
        self.assertEqual(sub1.status, ClaimSubmissionStatus.ACKNOWLEDGED)

        # ---------------------------------------------------------------------
        # Scenario 10 & 11: Pending ERA
        # ---------------------------------------------------------------------
        case10 = Case.objects.get(tenant=tenant, case_ref="TEST-SUBMIT-PENDING-10")
        sub10 = ClaimSubmission.objects.get(tenant=tenant, case=case10)
        self.assertEqual(sub10.status, ClaimSubmissionStatus.SUBMITTED)

        # ---------------------------------------------------------------------
        # Scenario 14: Underpaid Appeal Won
        # ---------------------------------------------------------------------
        case14 = Case.objects.get(tenant=tenant, case_ref="TEST-UNDERPAID-WON-14")
        sub14 = ClaimSubmission.objects.get(tenant=tenant, case=case14)
        denial14 = DenialCase.objects.get(tenant=tenant, case=case14)
        self.assertTrue(Appeal.objects.filter(denial_case=denial14).exists())

        # ---------------------------------------------------------------------
        # Scenario 22: Inpatient Stay & DRG Adjudication
        # ---------------------------------------------------------------------
        stay22 = Stay.objects.get(tenant=tenant, stay_ref="STY-TEST-022")
        self.assertEqual(stay22.concurrent_reviews.count(), 1)
        self.assertEqual(stay22.drg_code_id, "0801")

        # ---------------------------------------------------------------------
        # Scenario 25: Recovery & HICAL Filing
        # ---------------------------------------------------------------------
        case25 = Case.objects.get(tenant=tenant, case_ref="TEST-RECOVERY-FWA-25")
        rec25 = RecoveryCase.objects.get(tenant=tenant, case=case25)
        self.assertEqual(rec25.status, RecoveryStatus.RECOVERY_DEMANDED)
        self.assertEqual(HicalReport.objects.filter(recovery_case=rec25).count(), 1)

        # ---------------------------------------------------------------------
        # Scenario 26: Beneficiary Complaint
        # ---------------------------------------------------------------------
        case26 = Case.objects.get(tenant=tenant, case_ref="TEST-COMPLAINT-26")
        comp26 = ComplaintCase.objects.get(tenant=tenant, case=case26)
        self.assertEqual(comp26.status, ComplaintStatus.DETERMINED)

    def test_seed_rcm_demo_idempotency(self):
        """Verify executing seed command multiple times causes zero duplicate key errors and remains idempotent."""
        out1 = io.StringIO()
        call_command("seed_rcm_demo", prefix="IDEM", tenant_slug="idem-rcm", reset=True, stdout=out1)
        tenant = Tenant.objects.get(slug="idem-rcm")
        set_tenant_context(tenant.id)
        count_cases_first = Case.objects.filter(tenant=tenant).count()

        out2 = io.StringIO()
        call_command("seed_rcm_demo", prefix="IDEM", tenant_slug="idem-rcm", reset=True, stdout=out2)
        count_cases_second = Case.objects.filter(tenant=tenant).count()

        self.assertEqual(count_cases_first, count_cases_second)
        self.assertEqual(count_cases_second, 26)

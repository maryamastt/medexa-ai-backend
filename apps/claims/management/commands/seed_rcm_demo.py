"""
Comprehensive End-to-End RCM Mock Data Seeding Command.

Seeds detailed, realistic mock data for the entire Medexa Revenue Cycle
Management (RCM) structure from front-door encounter start to financial
reconciliation, payment posting, denials, appeals, and recoveries.

Covers all 13 core lifecycle scenarios:
  1.  DEMO-OPD-CLEAN           - Outpatient Happy Path / Clean Auto-Post
  2.  DEMO-PA-DOC-REQ          - Pre-Auth Required + Missing Docs -> HITL Approval
  3.  DEMO-CDI-BLOCK           - CDI Documentation Query Blocking Claim Assembly
  4.  DEMO-SCRUB-BLOCK         - Pre-Submission BRVR Validation Rule Blocker
  5.  DEMO-REJECT-RESUB        - Clearinghouse Technical Rejection & Resubmission Loop
  6.  DEMO-UNDERPAID-APPEAL    - Remittance Underpayment -> Denial Case -> Won Appeal
  7.  DEMO-WRITEOFF            - Contractual Fee Adjustment / Write-Off (No Appeal)
  8.  DEMO-UNMATCH-EXC         - Unmatched ERA Lines & Recon Exception Triage Worklist
  9.  DEMO-EMERGENCY-BYPASS    - Emergency Front Door Bypass & Post-Care Coverage Reconciliation
  10. DEMO-INPATIENT-DRG       - Full Inpatient Stay, IR-DRG Adjudication & Concurrent Reviews
  11. DEMO-SHADOW-DIVERGE      - AI Shadow Divergence, Human Override & Trust Graduation
  12. DEMO-RECOVERY-HICAL      - Post-Payment Audit Clawback & HICAL FWA Filing to DHIC
  13. DEMO-COMPLAINT           - Beneficiary / Provider Grievance & Complaint Workflow

Usage:
  python manage.py seed_rcm_demo
  python manage.py seed_rcm_demo --prefix RUN2 --tenant-slug rcm-demo
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
import uuid

from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone
import jwt

# Tenancy & Accounts
from apps.accounts.models import AppUser, Role, Tenant, UserRole
from apps.common.tenancy import set_tenant_context

# Common Enums & Encryption
from apps.common.encryption import hash_value
from apps.common.enums import (
    ActivityCodeSystem,
    AdmissionType,
    AgentDecisionValue,
    AgentKind,
    AgentMode,
    AppealAuthor,
    AppealStatus,
    AuditAction,
    AuthRequirement,
    BillingStatus,
    CaseStatus,
    CaseStatusField,
    ClaimSubmissionStatus,
    ComplaintCategory,
    ComplaintIntakeSource,
    ComplaintStatus,
    ConcurrentReviewStatus,
    CoverageStatus,
    DecisionStatus,
    DenialCategory,
    DenialFamily,
    DischargeDisposition,
    DivergenceStatus,
    DocumentState,
    EclaimTransactionType,
    EligibilityCheckType,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    EncounterType,
    Gender,
    HicalStatus,
    InvestigationStatus,
    LearningKind,
    ModelId,
    NetworkStatus,
    NoteKind,
    NoteSectionKind,
    NoteStatus,
    NotificationKind,
    OrderReleaseState,
    ParseStatus,
    PatientDecision,
    PayerInsightKind,
    PayerType,
    PaymentStatus,
    PreAuthDecision,
    PriorAuthRequirement,
    QueryReason,
    QueryStatus,
    ReconExceptionKind,
    ReconExceptionResolution,
    ReconExceptionStatus,
    ReconStatus,
    RecoveryReason,
    RecoveryStatus,
    RegulatoryAuthority,
    RegulatoryCategory,
    RemitLineStatus,
    ResubmissionStatus,
    ResubmissionType,
    ReviewPreparationStatus,
    ReviewStatus,
    RiskLevel,
    RuleSource,
    RuleStatus,
    ScrubSeverity,
    StayDecision,
    StayStatus,
    SubmissionStatus,
    SubrogationTarget,
    UserStatus,
    VarianceReasonCode,
    VarianceStatus,
    VisitType,
    WardType,
    WorkflowStep,
)

# Core Models
from apps.audit.models import AuditEvent, Provenance
from apps.agents.models import (
    AgentDecision,
    Divergence,
    DivergenceResolution,
    GraduationCell,
    LearningEvent,
    ModelInvocationLog,
    ShadowComparison,
)
from apps.analytics.models import DashboardSnapshot, ImpactMetric, Notification
from apps.claim_submission.models import (
    ClaimSubmission,
    EclaimPayload,
    Resubmission,
    ScrubFinding,
)
from apps.claims.models import (
    ActivityObservation,
    AdmissionInfo,
    Case,
    CaseStatusHistory,
    ConcurrentReview,
    Coverage,
    DenialCode,
    Diagnosis,
    DictCpt,
    DictDdc,
    DictIcd10cm,
    DictIrdrg,
    DischargeSummary,
    DrgPricing,
    Patient,
    Payer,
    PayerInsight,
    PayerPlaybook,
    PayerStats,
    RefBenefitPackage,
    RefObservationCode,
    Referral,
    ServiceLine,
    Stay,
    StayCoverage,
    SupportingDoc,
    Tpa,
)
from apps.denials.models import (
    Appeal,
    ComplaintCase,
    DenialCase,
    HicalReport,
    RecoveryCase,
)
from apps.eligibility.models import (
    EligibilityBenefit,
    EligibilityCheck,
    EligibilityCheckItem,
)
from apps.encounters.models import (
    ConsultationNote,
    DocumentationQuery,
    Encounter,
    NoteSection,
    ServiceOrder,
    Visit,
)
from apps.preauth.models import (
    AuthorizationRequest,
    DocumentRequirement,
    PriorAuthPolicy,
)
from apps.reconciliation.models import (
    Reconciliation,
    ReconException,
    RemitLine,
    Remittance,
    Variance,
)
from apps.rules.models import (
    AdmissionRule,
    BrvrRule,
    RegulatoryRule,
    ResolutionCategory,
    Rule,
    RuleVersion,
)


class Command(BaseCommand):
    help = "Seeds comprehensive end-to-end RCM demo mock data across 13 core lifecycle scenarios."

    def add_arguments(self, parser):
        parser.add_argument(
            "--prefix",
            default="DEMO",
            help="Prefix for Case Refs and Claim IDs (default: DEMO)",
        )
        parser.add_argument(
            "--tenant-slug",
            default="rcm-demo",
            help="Tenant slug to seed under (default: rcm-demo)",
        )
        parser.add_argument(
            "--tenant-name",
            default="Medexa Regional Medical Center",
            help="Tenant display name (default: Medexa Regional Medical Center)",
        )

    def handle(self, *args, **options):
        prefix = options["prefix"].strip().upper()
        tenant_slug = options["tenant_slug"].strip().lower()
        tenant_name = options["tenant_name"].strip()

        self.stdout.write(self.style.MIGRATE_HEADING("================================================================================"))
        self.stdout.write(self.style.MIGRATE_HEADING("MEDEXA REVENUE CYCLE MANAGEMENT (RCM) MASTER DATA SEEDER"))
        self.stdout.write(self.style.MIGRATE_HEADING("================================================================================"))

        # ---------------------------------------------------------------------
        # 1. Tenancy & Staff Accounts
        # ---------------------------------------------------------------------
        tenant, _ = Tenant.objects.get_or_create(
            slug=tenant_slug,
            defaults={
                "name": tenant_name,
                "facility_license": "DHA-F-0042918",
                "region": "me-central-1",
                "settings": {"auto_scrub": True, "pki_enabled": True},
            },
        )
        set_tenant_context(tenant.id)

        admin_role, _ = Role.objects.get_or_create(
            key="admin", defaults={"name": "Administrator", "scopes": ["*"], "is_system": True}
        )
        reviewer_role, _ = Role.objects.get_or_create(
            key="reviewer", defaults={"name": "RCM Reviewer", "scopes": ["claims:*", "recon:*"], "is_system": True}
        )

        admin_user, _ = AppUser.objects.get_or_create(
            email=f"admin@{tenant_slug}.medexa.local",
            defaults={
                "tenant": tenant,
                "display_name": "Dr. Sarah Al Hashimi (Chief Medical Officer)",
                "cognito_sub": f"local:{tenant_slug}-admin",
                "status": UserStatus.ACTIVE,
            },
        )
        reviewer_user, _ = AppUser.objects.get_or_create(
            email=f"reviewer@{tenant_slug}.medexa.local",
            defaults={
                "tenant": tenant,
                "display_name": "Fatima Mansoor (Lead RCM Specialist)",
                "cognito_sub": f"local:{tenant_slug}-reviewer",
                "status": UserStatus.ACTIVE,
            },
        )
        clinician_user, _ = AppUser.objects.get_or_create(
            email=f"clinician@{tenant_slug}.medexa.local",
            defaults={
                "tenant": tenant,
                "display_name": "Dr. Tariq Farooq (Consultant Orthopedic & ER)",
                "cognito_sub": f"local:{tenant_slug}-clinician",
                "status": UserStatus.ACTIVE,
            },
        )

        UserRole.objects.get_or_create(tenant=tenant, user=admin_user, role=admin_role)
        UserRole.objects.get_or_create(tenant=tenant, user=reviewer_user, role=reviewer_role)

        self.stdout.write(self.style.SUCCESS(f"[1/8] Tenancy & Users initialized for tenant: {tenant.name} ({tenant.slug})"))

        # ---------------------------------------------------------------------
        # 2. Reference Catalogs & Master Dictionaries
        # ---------------------------------------------------------------------
        cpt_codes = {
            "99213": ("Office/outpatient visit established, low complexity", "E&M"),
            "99214": ("Office/outpatient visit established, moderate complexity", "E&M"),
            "99215": ("Office/outpatient visit established, high complexity", "E&M"),
            "99284": ("Emergency department visit, high severity", "Emergency"),
            "70551": ("MRI Brain without contrast", "Radiology"),
            "76700": ("Ultrasound abdominal, complete", "Radiology"),
            "85025": ("Complete Blood Count (CBC) with automated differential", "Laboratory"),
            "80053": ("Comprehensive Metabolic Panel", "Laboratory"),
            "93000": ("Electrocardiogram (ECG) 12-lead with interpretation", "Cardiology"),
            "20610": ("Arthrocentesis, aspiration and/or injection major joint", "Surgery"),
            "29881": ("Arthroscopy, knee, surgical; with meniscectomy (medial or lateral)", "Surgery"),
            "27447": ("Arthroplasty, knee, condyle and plateau; medial and lateral compartments", "Surgery"),
            "17000": ("Destruction premalignant lesion, first lesion", "Dermatology"),
        }
        for code, (desc, group) in cpt_codes.items():
            DictCpt.objects.get_or_create(code=code, defaults={"description": desc, "group_name": group, "active": True})

        icd_codes = {
            "M17.11": "Unilateral primary osteoarthritis, right knee",
            "M17.12": "Unilateral primary osteoarthritis, left knee",
            "M23.22": "Derangement of meniscus due to old tear or injury, right knee",
            "E11.9": "Type 2 diabetes mellitus without complications",
            "I10": "Essential (primary) hypertension",
            "R07.9": "Chest pain, unspecified",
            "M54.5": "Low back pain, unspecified",
            "S82.001A": "Unspecified fracture of right patella, initial encounter for closed fracture",
            "L57.0": "Actinic keratosis",
            "G43.909": "Migraine, unspecified, not intractable, without status migrainosus",
            "J06.9": "Acute upper respiratory infection, unspecified",
        }
        for code, desc in icd_codes.items():
            DictIcd10cm.objects.get_or_create(code=code, defaults={"description": desc, "active": True})

        denial_codes = {
            "CO-151": ("Payment adjusted because the payer deems the information submitted does not support this level of service", DenialFamily.CODE),
            "CO-45": ("Charge exceeds fee schedule/maximum allowable or contracted/legislated fee arrangement", DenialFamily.PRCE),
            "AUTH-001": ("Prior authorization required but not obtained", DenialFamily.AUTH),
            "MNEC-001": ("Service not deemed medically necessary based on clinical criteria", DenialFamily.MNEC),
            "CODE-004": ("Service line procedure code incompatible with primary diagnosis code", DenialFamily.CODE),
            "ELIG-002": ("Patient insurance coverage inactive/lapsed on date of service", DenialFamily.ELIG),
            "DUPL-001": ("Duplicate claim submission detected", DenialFamily.DUPL),
            "BENX-001": ("Annual maximum benefit limit exceeded", DenialFamily.BENX),
            "PRCE-002": ("Contractual fee schedule rate applied", DenialFamily.PRCE),
            "WRNG-001": ("Clinician identifier/licence number does not match registered facility", DenialFamily.WRNG),
        }
        for code, (desc, fam) in denial_codes.items():
            DenialCode.objects.get_or_create(code=code, defaults={"description": desc, "family": fam})

        RefBenefitPackage.objects.get_or_create(code="ENHANCED-GOLD", defaults={"description": "Enhanced Gold Network Comprehensive"})
        RefBenefitPackage.objects.get_or_create(code="BASIC-SILVER", defaults={"description": "Essential Basic Silver Network"})

        RefObservationCode.objects.get_or_create(code="CLINICAL-INDICATION", defaults={"description": "Clinical justification / chief indication", "value_type": "text"})
        RefObservationCode.objects.get_or_create(code="MEASURED-DURATION", defaults={"description": "Measured procedure duration in minutes", "value_type": "integer"})

        DrgPricing.objects.get_or_create(
            irdrg_code="0801",
            defaults={
                "description": "Total Knee Replacement / Major Joint Reconstruction",
                "base_price_aed": Decimal("28500.00"),
                "relative_weight": Decimal("2.450"),
                "avg_los_days": 4,
            },
        )

        resolution_categories = [
            ("agent-gap", "Agent Gap / Missing Domain Knowledge", True, 1),
            ("new-payer-rule", "New Payer Rule / Clinical Policy Update", True, 2),
            ("provider-workflow-issue", "Provider Workflow / Documentation Omission", False, 3),
            ("coding-data-issue", "Coding & Data Discrepancy", False, 4),
            ("missing-document-issue", "Missing Clinical Attachment", False, 5),
            ("human-reviewer-correction", "Human Reviewer Manual Correction", False, 6),
            ("payer-clearinghouse-ambiguity", "Payer/Clearinghouse Ambiguity", False, 7),
            ("no-action-required", "No Action Required / False Alarm", False, 8),
        ]
        for key, label, change, order in resolution_categories:
            ResolutionCategory.objects.get_or_create(key=key, defaults={"label": label, "rules_engine_change": change, "sort_order": order})

        BrvrRule.objects.get_or_create(
            ecl_vr_id="ECL-VR-001",
            defaults={
                "object": "Claim",
                "element": "ProviderID",
                "rule": "Provider ID must match licensed facility licence in eClaimLink registry",
                "transactions": ["Claim.Submission", "Prior.Request"],
                "local": False,
            },
        )
        BrvrRule.objects.get_or_create(
            ecl_vr_id="ECL-VR-014",
            defaults={
                "object": "Activity",
                "element": "Modifier",
                "rule": "Bilateral surgical and radiological procedures require laterality modifier (RT/LT/50)",
                "transactions": ["Claim.Submission"],
                "local": False,
            },
        )
        BrvrRule.objects.get_or_create(
            ecl_vr_id="ECL-VR-022",
            defaults={
                "object": "Activity",
                "element": "PriorAuthorizationID",
                "rule": "Activity flagged as requiring authorization must carry valid PriorAuthorizationID",
                "transactions": ["Claim.Submission"],
                "local": False,
            },
        )

        RegulatoryRule.objects.get_or_create(
            key="DHA-CIRC-2023-04",
            defaults={
                "category": RegulatoryCategory.CLAIMS_PROCEDURE,
                "title": "DHA Standard Claims Adjudication & Clean Claim Requirements",
                "citation": "DHA Circular No. 2023/04",
                "summary": "Mandates clean claim processing timelines, electronic ERA remittance within 30 calendar days, and standardized appeal deadlines.",
                "full_text": "All licensed healthcare facilities and insurance payers operating within the Emirate of Dubai must adhere to standard electronic claim validation registers...",
                "authority": RegulatoryAuthority.DHA,
                "deadline_days": 30,
            },
        )
        RegulatoryRule.objects.get_or_create(
            key="DHIC-LAW-11-2013",
            defaults={
                "category": RegulatoryCategory.RECOVERY,
                "title": "Dubai Health Insurance Law No. 11/2013 on Fraud, Waste, and Abuse (FWA)",
                "citation": "Dubai Law No. 11 of 2013",
                "summary": "Governs statutory recovery protocols, provider audits, mandatory HICAL reporting, and civil penalties for improper billing practices.",
                "full_text": "In accordance with Dubai Law No. 11 of 2013 regarding Health Insurance in the Emirate of Dubai, recoveries for duplicate billing and overbilling must be reported...",
                "authority": RegulatoryAuthority.DHIC,
                "penalty_aed": Decimal("50000.00"),
            },
        )

        # Baseline Rules & Rule Versions
        rule_opd, _ = Rule.objects.get_or_create(
            tenant=tenant,
            code="MEDEXA-EAM-001",
            defaults={
                "source": RuleSource.MEDEXA,
                "workflow_step": WorkflowStep.ELIGIBILITY,
                "scope": "E&M Outpatient Services",
                "condition": "patient.coverage.status == 'Active' and coverage.network == 'In-network'",
                "handling": "Approve standard OPD consultation with contracted copay",
                "provenance": "DHA Standard outpatient policy",
                "status": RuleStatus.ACTIVE,
            },
        )
        RuleVersion.objects.get_or_create(
            rule=rule_opd,
            version=1,
            defaults={
                "ruleset_version": "v1.0.0",
                "effective_date": date(2025, 1, 1),
                "definition": {
                    "condition": "patient.coverage.status == 'Active'",
                    "outcome": "PASS",
                    "text": "Active coverage in-network auto-approves outpatient E&M visit",
                },
            },
        )

        rule_mri, _ = Rule.objects.get_or_create(
            tenant=tenant,
            code="DAMAN-RAD-70551",
            defaults={
                "source": RuleSource.MEDEXA,
                "payer": "DAMAN",
                "workflow_step": WorkflowStep.PRE_AUTHORIZATION,
                "scope": "High Cost Advanced Neuroimaging",
                "condition": "service_code == '70551' and missing_docs.count > 0",
                "handling": "Block prior-authorization until MRI clinical indication and neurological evaluation report are attached",
                "provenance": "Daman Prior Authorization Guideline 2025-V2",
                "status": RuleStatus.ACTIVE,
            },
        )
        RuleVersion.objects.get_or_create(
            rule=rule_mri,
            version=1,
            defaults={
                "ruleset_version": "v1.2.0",
                "effective_date": date(2025, 1, 1),
                "definition": {
                    "condition": "service_code == '70551'",
                    "outcome": "WARNING",
                    "reason_code": "MISSING_CLINICAL_DOCS",
                    "text": "Advanced neuroimaging requires attached clinical justification",
                },
            },
        )

        self.stdout.write(self.style.SUCCESS("[2/8] Master dictionaries, codes, regulations & BRVR rules seeded."))

        # ---------------------------------------------------------------------
        # 3. Payers, TPAs, Playbooks & Insights
        # ---------------------------------------------------------------------
        daman, _ = Payer.objects.get_or_create(
            payer_code="DAMAN",
            defaults={"name": "National Health Insurance Company - Daman", "license": "INS-DAMAN-001", "type": PayerType.INSURANCE},
        )
        nextcare, _ = Payer.objects.get_or_create(
            payer_code="NEXTCARE",
            defaults={"name": "NextCare Insurance Management", "license": "INS-NEXTCARE-002", "type": PayerType.INSURANCE},
        )
        thiqa, _ = Payer.objects.get_or_create(
            payer_code="THIQA",
            defaults={"name": "Thiqa Government Health Scheme", "license": "GOV-THIQA-001", "type": PayerType.GOVERNMENT},
        )
        tpa_nas, _ = Tpa.objects.get_or_create(tpa_code="NAS", defaults={"name": "NAS Administration Services"})

        playbook, _ = PayerPlaybook.objects.get_or_create(
            tenant=tenant, payer=daman, defaults={"summary": "Daman operational intelligence: strictly enforces BRVR laterality and 14-day appeal deadlines."}
        )
        PayerInsight.objects.get_or_create(
            tenant=tenant,
            payer=daman,
            playbook=playbook,
            text="High appeal recovery rate (82%) on authorization denials when peer-reviewed clinical notes are attached.",
            defaults={"kind": PayerInsightKind.GOTCHA, "learned_from": "Historical claims review 2025"},
        )
        PayerStats.objects.update_or_create(
            tenant=tenant,
            payer=daman,
            period="2026-Q1",
            defaults={"approval_rate": Decimal("91.50"), "denial_rate": Decimal("8.50"), "avg_turnaround_mins": 45},
        )

        self.stdout.write(self.style.SUCCESS("[3/8] Payers, TPAs and Payer Intelligence configured."))

        # ---------------------------------------------------------------------
        # 4. Scenario Data Builder Function
        # ---------------------------------------------------------------------
        now = timezone.now()
        today = timezone.localdate()

        def create_patient_and_coverage(
            mrn_suffix: str,
            full_name: str,
            eid_digits: str,
            payer_obj: Payer,
            member_suffix: str,
            deductible: Decimal = Decimal("500.00"),
            deductible_rem: Decimal = Decimal("200.00"),
            coverage_status: str = CoverageStatus.ACTIVE,
            network_status: str = NetworkStatus.IN_NETWORK,
        ) -> tuple[Patient, Coverage]:
            patient, created = Patient.objects.get_or_create(
                tenant=tenant,
                mrn=f"MRN-{prefix}-{mrn_suffix}",
                defaults={
                    "date_of_birth": date(1988, 5, 14),
                    "gender": Gender.MALE if any(name in full_name for name in ["Omar", "Tariq", "Rashid", "Ahmed", "Zayed", "Khalid", "Sultan"]) else Gender.FEMALE,
                    "nationality": "ARE",
                    "contact_email": f"{mrn_suffix.lower()}@patient.medexa.ae",
                    "city": "Dubai",
                },
            )
            if created or not patient.get_full_name():
                patient.set_emirates_id(f"784-1988-{eid_digits}-1")
                patient.set_full_name(full_name)
                patient.set_passport_number(f"N{eid_digits[:7]}")
                patient.set_contact_phone("+971501234567")
                patient.save()

            coverage, cov_created = Coverage.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                payer=payer_obj,
                member_id_hash=hash_value(f"MEM-{prefix}-{member_suffix}"),
                defaults={
                    "tpa": tpa_nas,
                    "plan_name": f"{payer_obj.name} Gold Comprehensive",
                    "coverage_type": "Comprehensive Comprehensive Healthcare Plan",
                    "network_status": network_status,
                    "effective_from": today - timedelta(days=180),
                    "effective_to": today + timedelta(days=185),
                    "deductible_aed": deductible,
                    "deductible_remaining_aed": deductible_rem,
                    "referral_required": False,
                    "status": coverage_status,
                    "package_name_id": "ENHANCED-GOLD",
                },
            )
            if cov_created:
                coverage.set_member_id(f"MEM-{prefix}-{member_suffix}")
                coverage.set_policy_number(f"POL-MEDEXA-{member_suffix}")
                coverage.save()

            return patient, coverage

        def create_visit_and_encounter(
            patient: Patient,
            coverage: Coverage,
            department: str,
            dept_key: str,
            visit_type: str = VisitType.WALK_IN,
            facility_id: str = "FAC-DUBAI-MAIN",
            eligibility_outcome: str = EligibilityOutcome.ELIGIBLE,
            chief_complaint: str = "Routine clinical consultation",
        ) -> tuple[Visit, Encounter, ConsultationNote]:
            visit, _ = Visit.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                department=department,
                defaults={
                    "facility_id": facility_id,
                    "visit_type": visit_type,
                    "coverage": coverage,
                    "checked_in_at": now - timedelta(hours=3),
                    "checked_in_by": reviewer_user,
                    "eligibility_state": eligibility_outcome,
                },
            )
            visit.set_emirates_id(patient.get_emirates_id())
            visit.save()

            encounter, _ = Encounter.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                facility_id=facility_id,
                clinician_id="DR-FAROOQ-01",
                defaults={
                    "encounter_type": EncounterType.OUTPATIENT if visit_type != VisitType.EMERGENCY else EncounterType.EMERGENCY,
                    "start_at": now - timedelta(hours=2, minutes=45),
                    "end_at": now - timedelta(hours=2),
                },
            )
            encounter.set_presenting_complaint(chief_complaint)
            encounter.save()

            note, _ = ConsultationNote.objects.get_or_create(
                tenant=tenant,
                visit=visit,
                encounter=encounter,
                defaults={
                    "note_kind": NoteKind.CONSULTATION,
                    "status": NoteStatus.SIGNED,
                    "signed_at": now - timedelta(hours=1, minutes=50),
                    "signed_by": clinician_user,
                    "signer_licence_id": "DHA-MD-88392",
                    "content_hash": b"medexa_verified_clinical_note_signature_hash_001",
                },
            )

            # Mandatory Note Sections
            sections_data = [
                (NoteSectionKind.CHIEF_COMPLAINT, f"Patient presents with: {chief_complaint}"),
                (NoteSectionKind.HPI, "Symptoms started 4 days ago. Severity is moderate, intermittent. Aggravated by weight-bearing."),
                (NoteSectionKind.HISTORIES, "Past Medical History: None significant. Allergies: NKDA. Medications: None."),
                (NoteSectionKind.PHYSICAL_EXAMINATION, "Vitals stable. BP 120/80, HR 72, Temp 36.8C. Clear chest, regular rhythm. Localized tenderness noted."),
                (NoteSectionKind.MDM, "Clinical decision making: Ordered appropriate diagnostic evaluations and conservative therapy."),
            ]
            for sec_kind, body in sections_data:
                sec, _ = NoteSection.objects.get_or_create(
                    tenant=tenant, note=note, section=sec_kind, defaults={"authored_by": clinician_user, "ai_assisted": True}
                )
                sec.set_body(body)
                sec.save()

            return visit, encounter, note

        self.stdout.write(self.style.MIGRATE_HEADING("\n[4/8] Building all 13 RCM Lifecycle Test Scenarios..."))

        demo_summary_rows = []

        # =====================================================================
        # SCENARIO 1: DEMO-OPD-CLEAN (Happy Path / Clean Auto-Post)
        # =====================================================================
        s1_case_ref = f"{prefix}-OPD-CLEAN"
        p1, cov1 = create_patient_and_coverage("01", "Amina Al Mansoori", "1111111", daman, "01")
        v1, enc1, note1 = create_visit_and_encounter(p1, cov1, "General OPD", "opd-clean", chief_complaint="Follow-up chronic management and routine lab check")

        # Eligibility Check
        el1, _ = EligibilityCheck.objects.get_or_create(
            tenant=tenant,
            visit=v1,
            defaults={
                "department": "General OPD",
                "outcome": EligibilityOutcome.ELIGIBLE,
                "status": EligibilityStatus.COMPLETED,
                "verification_method": "eClaimLink Realtime Bridge",
                "network_status": NetworkStatus.IN_NETWORK,
                "deductible_aed": Decimal("0.00"),
                "deductible_remaining_aed": Decimal("0.00"),
                "referral_required": False,
                "auth_required": False,
            },
        )
        for check_type in [EligibilityCheckType.MEMBERSHIP, EligibilityCheckType.COVERAGE_VALIDITY, EligibilityCheckType.DEMOGRAPHIC_MATCH, EligibilityCheckType.PROCEDURE_COVERAGE]:
            EligibilityCheckItem.objects.get_or_create(
                tenant=tenant, eligibility_check=el1, check_type=check_type, defaults={"result": EligibilityItemResult.PASS, "detail": "Verified successfully"}
            )
        EligibilityBenefit.objects.get_or_create(
            tenant=tenant, eligibility_check=el1, category="Consultation", defaults={"covered": True, "copay_aed": Decimal("30.00"), "coinsurance_pct": Decimal("0.00")}
        )

        # Pre-Auth Policy & Service Order (Not Required)
        cpt_99213 = DictCpt.objects.get(code="99213")
        cpt_85025 = DictCpt.objects.get(code="85025")
        PriorAuthPolicy.objects.update_or_create(
            payer="DAMAN", service_code=cpt_99213, defaults={"service_label": "Office visit", "requirement": PriorAuthRequirement.NOT_REQUIRED, "policy_ref": "DAMAN-EAM-AUTO"}
        )
        ServiceOrder.objects.get_or_create(
            tenant=tenant,
            visit=v1,
            encounter=enc1,
            note=note1,
            code=cpt_99213,
            defaults={"description": "Established office visit", "ordered_by": clinician_user, "ordered_at": now - timedelta(hours=2), "auth_requirement": AuthRequirement.NOT_REQUIRED, "release_state": OrderReleaseState.RELEASED},
        )

        # Case Aggregate
        case1, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s1_case_ref,
            defaults={
                "patient": p1,
                "coverage": cov1,
                "encounter": enc1,
                "visit": v1,
                "consultation_note": note1,
                "payer": daman,
                "service_summary": "OPD consultation + CBC blood test",
                "workflow_step": WorkflowStep.ELIGIBILITY,
                "risk_level": RiskLevel.LOW,
                "readiness_score": 98,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Clean claim with verified active coverage and fully documented clinical notes.",
                "sla_minutes_remaining": 120,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.RECONCILED,
                "status": CaseStatus.APPROVED,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case1, code_id="E11.9", defaults={"description": "Type 2 diabetes mellitus", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        sl1_1, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case1, activity_id="1", defaults={"code": cpt_99213, "description": "Office visit", "net_aed": Decimal("150.00"), "requested_amount_aed": Decimal("150.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sl1_2, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case1, activity_id="2", defaults={"code": cpt_85025, "description": "CBC test", "net_aed": Decimal("100.00"), "requested_amount_aed": Decimal("100.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )

        # Claim Submission & Payload
        sub1, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case1,
            defaults={
                "claim_id": s1_case_ref,
                "payer": daman,
                "gross_aed": Decimal("250.00"),
                "net_aed": Decimal("250.00"),
                "status": ClaimSubmissionStatus.ACKNOWLEDGED,
                "submitted_at": now - timedelta(hours=1),
                "acknowledged_at": now - timedelta(minutes=45),
            },
        )
        EclaimPayload.objects.get_or_create(
            tenant=tenant,
            claim_submission=sub1,
            defaults={
                "transaction_type": EclaimTransactionType.CLAIM_SUBMISSION,
                "sender_id": tenant.facility_license,
                "receiver_id": "DAMAN",
                "payer_id": "DAMAN",
                "xml_s3_key": f"eclaim/{tenant.id}/{sub1.id}/submission.xml",
                "signature_ref": f"SIG-PKI-{s1_case_ref}",
            },
        )

        # ERA Remittance & Matched Reconciliation
        rem1, _ = Remittance.objects.get_or_create(
            tenant=tenant,
            payment_reference=f"ERA-{s1_case_ref}",
            claim_submission=sub1,
            defaults={
                "transaction_reference": f"TX-DHPO-{s1_case_ref}",
                "date_settlement": today,
                "xml_s3_key": f"era/{tenant.id}/{sub1.id}/remittance.xml",
                "parse_status": ParseStatus.PARSED,
            },
        )
        RemitLine.objects.get_or_create(
            tenant=tenant, remittance=rem1, activity_id="1", defaults={"code": "99213", "net_aed": Decimal("150.00"), "payment_amount_aed": Decimal("150.00"), "status": RemitLineStatus.MATCHED, "service_line": sl1_1}
        )
        RemitLine.objects.get_or_create(
            tenant=tenant, remittance=rem1, activity_id="2", defaults={"code": "85025", "net_aed": Decimal("100.00"), "payment_amount_aed": Decimal("100.00"), "status": RemitLineStatus.MATCHED, "service_line": sl1_2}
        )
        Reconciliation.objects.update_or_create(
            tenant=tenant,
            case=case1,
            defaults={
                "claim_id": s1_case_ref,
                "payer": daman,
                "billed_aed": Decimal("250.00"),
                "paid_aed": Decimal("250.00"),
                "variance_aed": Decimal("0.00"),
                "status": ReconStatus.MATCHED,
                "remittance": rem1,
                "investigation_status": InvestigationStatus.NONE,
                "posted_at": now,
            },
        )
        demo_summary_rows.append((s1_case_ref, str(case1.id), "Reconciled / Paid", "Clean auto-post complete -> Ready for E2E read verification"))

        # =====================================================================
        # SCENARIO 2: DEMO-PA-DOC-REQ (Pre-Auth Required -> Missing Docs -> Resolved)
        # =====================================================================
        s2_case_ref = f"{prefix}-PA-DOC-REQ"
        p2, cov2 = create_patient_and_coverage("02", "Rashid Al Nuaimi", "2222222", daman, "02")
        v2, enc2, note2 = create_visit_and_encounter(p2, cov2, "Neurology & Imaging", "pa-doc-req", chief_complaint="Severe intractable migraine with focal neurological deficit")

        cpt_70551 = DictCpt.objects.get(code="70551")
        PriorAuthPolicy.objects.update_or_create(
            payer="DAMAN",
            service_code=cpt_70551,
            defaults={
                "service_label": "MRI Brain without contrast",
                "requirement": PriorAuthRequirement.REQUIRED,
                "required_docs": ["Neurological Evaluation Report", "Clinical Indication Justification"],
                "policy_ref": "DAMAN-RAD-70551-REQ",
            },
        )
        case2, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s2_case_ref,
            defaults={
                "patient": p2,
                "coverage": cov2,
                "encounter": enc2,
                "visit": v2,
                "consultation_note": note2,
                "payer": daman,
                "service_summary": "MRI Brain with Prior-Auth",
                "risk_level": RiskLevel.MEDIUM,
                "readiness_score": 95,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Prior authorization obtained (AUTH-DAMAN-70551-01) and attached to service line.",
                "sla_minutes_remaining": 80,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.PAID,
                "status": CaseStatus.APPROVED,
            },
        )
        auth_req2, _ = AuthorizationRequest.objects.get_or_create(
            tenant=tenant,
            case=case2,
            defaults={
                "requirement": AuthRequirement.REQUIRED,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "payer_decision": DecisionStatus.APPROVED,
                "approval_likelihood": 95,
                "top_factors": ["Complete neuro examination attached", "Failed primary medical therapy documented"],
            },
        )
        order2, _ = ServiceOrder.objects.get_or_create(
            tenant=tenant,
            visit=v2,
            encounter=enc2,
            note=note2,
            code=cpt_70551,
            defaults={
                "description": "MRI Brain without contrast",
                "ordered_by": clinician_user,
                "ordered_at": now - timedelta(hours=2),
                "auth_requirement": AuthRequirement.REQUIRED,
                "auth_request": auth_req2,
                "authorization_number": "AUTH-DAMAN-70551-01",
                "release_state": OrderReleaseState.RELEASED,
            },
        )
        DocumentRequirement.objects.get_or_create(
            tenant=tenant,
            authorization_request=auth_req2,
            label="Neurological Evaluation Report",
            defaults={"state": DocumentState.PROVIDED, "note": "Attached clinical neuro consult note"},
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case2, code_id="G43.909", defaults={"description": "Migraine, unspecified", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        ServiceLine.objects.get_or_create(
            tenant=tenant,
            case=case2,
            activity_id="1",
            defaults={
                "code": cpt_70551,
                "description": "MRI Brain without contrast",
                "net_aed": Decimal("1850.00"),
                "requested_amount_aed": Decimal("1850.00"),
                "approved_amount_aed": Decimal("1850.00"),
                "clinician_id": "DR-FAROOQ-01",
                "auth_required": True,
                "auth_decision": DecisionStatus.APPROVED,
                "prior_authorization_id": "AUTH-DAMAN-70551-01",
                "doc_ready": True,
            },
        )
        ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case2,
            defaults={"claim_id": s2_case_ref, "payer": daman, "gross_aed": Decimal("1850.00"), "net_aed": Decimal("1850.00"), "status": ClaimSubmissionStatus.ACKNOWLEDGED},
        )
        demo_summary_rows.append((s2_case_ref, str(case2.id), "Pre-Auth Approved", "Test Pre-Auth API -> /orders/{order_id}/authorization"))

        # =====================================================================
        # SCENARIO 3: DEMO-CDI-BLOCK (CDI Query Blocking Claim Assembly)
        # =====================================================================
        s3_case_ref = f"{prefix}-CDI-BLOCK"
        p3, cov3 = create_patient_and_coverage("03", "Layla Al Mansoor", "3333333", nextcare, "03")
        v3, enc3, note3 = create_visit_and_encounter(p3, cov3, "Cardiology Clinic", "cdi-block", chief_complaint="Chest tightness, shortness of breath on exertion")

        cpt_99215 = DictCpt.objects.get(code="99215")
        case3, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s3_case_ref,
            defaults={
                "patient": p3,
                "coverage": cov3,
                "encounter": enc3,
                "visit": v3,
                "consultation_note": note3,
                "payer": nextcare,
                "service_summary": "Cardiology Level 5 Consultation",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 60,
                "agent_decision": AgentDecisionValue.PARTIAL,
                "agent_explanation": "Documentation query open regarding medical decision making complexity.",
                "sla_minutes_remaining": 40,
                "review_status": ReviewStatus.PENDING,
                "submission_status": SubmissionStatus.NOT_READY,
                "billing_status": BillingStatus.CODING,
                "status": CaseStatus.PENDING,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case3, code_id="R07.9", defaults={"description": "Chest pain, unspecified", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        ServiceLine.objects.get_or_create(
            tenant=tenant,
            case=case3,
            activity_id="1",
            defaults={"code": cpt_99215, "description": "Office visit level 5", "net_aed": Decimal("450.00"), "requested_amount_aed": Decimal("450.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": False},
        )
        DocumentationQuery.objects.get_or_create(
            tenant=tenant,
            case=case3,
            note=note3,
            reason=QueryReason.MISSING_MDM,
            defaults={
                "question": "MDM complexity documented does not satisfy Level 5 E/M criteria. Please clarify risk of morbidity and diagnostic test review.",
                "raised_by": reviewer_user,
                "raised_at": now - timedelta(hours=1),
                "status": QueryStatus.OPEN,
            },
        )
        demo_summary_rows.append((s3_case_ref, str(case3.id), "CDI Query Open", "Test Claim Assembly gate -> should raise QUERY_OPEN"))

        # =====================================================================
        # SCENARIO 4: DEMO-SCRUB-BLOCK (Pre-Submission BRVR Rule Blocker)
        # =====================================================================
        s4_case_ref = f"{prefix}-SCRUB-BLOCK"
        p4, cov4 = create_patient_and_coverage("04", "Zayed Al Dhaheri", "4444444", daman, "04")
        v4, enc4, note4 = create_visit_and_encounter(p4, cov4, "Orthopedic Surgery", "scrub-block", chief_complaint="Knee locking and medial joint pain")

        cpt_29881 = DictCpt.objects.get(code="29881")
        case4, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s4_case_ref,
            defaults={
                "patient": p4,
                "coverage": cov4,
                "encounter": enc4,
                "visit": v4,
                "consultation_note": note4,
                "payer": daman,
                "service_summary": "Knee Arthroscopy Meniscectomy",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 45,
                "agent_decision": AgentDecisionValue.DENY,
                "agent_explanation": "BRVR validation rule ECL-VR-014 triggered: Missing bilateral/laterality modifier.",
                "sla_minutes_remaining": 30,
                "review_status": ReviewStatus.PENDING,
                "submission_status": SubmissionStatus.NOT_READY,
                "billing_status": BillingStatus.CODING,
                "status": CaseStatus.PENDING,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case4, code_id="M23.22", defaults={"description": "Derangement of meniscus, right knee", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        ServiceLine.objects.get_or_create(
            tenant=tenant,
            case=case4,
            activity_id="1",
            defaults={"code": cpt_29881, "description": "Knee arthroscopy meniscectomy", "net_aed": Decimal("3500.00"), "requested_amount_aed": Decimal("3500.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True},
        )
        sub4, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case4,
            defaults={"claim_id": s4_case_ref, "payer": daman, "gross_aed": Decimal("3500.00"), "net_aed": Decimal("3500.00"), "status": ClaimSubmissionStatus.SCRUBBING, "scrub_flags": 1},
        )
        ScrubFinding.objects.get_or_create(
            tenant=tenant,
            claim_submission=sub4,
            brvr_rule_id="ECL-VR-014",
            defaults={
                "object": "Activity",
                "element": "Modifier",
                "message": "BRVR Rule ECL-VR-014: Bilateral surgical procedure code 29881 requires laterality modifier (RT or LT).",
                "severity": ScrubSeverity.BLOCKER,
                "fix": "Add RT modifier to specify right knee procedure.",
            },
        )
        demo_summary_rows.append((s4_case_ref, str(case4.id), "Scrub Blocked", "Test Scrub Agent -> /v1/cases/{caseId}/submission/scrub"))

        # =====================================================================
        # SCENARIO 5: DEMO-REJECT-RESUB (Clearinghouse Rejection & Resubmission)
        # =====================================================================
        s5_case_ref = f"{prefix}-REJECT-RESUB"
        p5, cov5 = create_patient_and_coverage("05", "Noura Al Mazrouei", "5555555", thiqa, "05")
        v5, enc5, note5 = create_visit_and_encounter(p5, cov5, "Dermatology Clinic", "reject-resub", chief_complaint="Skin lesion destruction on face")

        cpt_17000 = DictCpt.objects.get(code="17000")
        case5, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s5_case_ref,
            defaults={
                "patient": p5,
                "coverage": cov5,
                "encounter": enc5,
                "visit": v5,
                "consultation_note": note5,
                "payer": thiqa,
                "service_summary": "Premalignant lesion destruction",
                "risk_level": RiskLevel.LOW,
                "readiness_score": 90,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Corrected clinician license re-lodged successfully.",
                "sla_minutes_remaining": 90,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "status": CaseStatus.APPROVED,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case5, code_id="L57.0", defaults={"description": "Actinic keratosis", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        ServiceLine.objects.get_or_create(
            tenant=tenant,
            case=case5,
            activity_id="1",
            defaults={"code": cpt_17000, "description": "Destruction premalignant lesion", "net_aed": Decimal("350.00"), "requested_amount_aed": Decimal("350.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True},
        )
        sub5, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case5,
            defaults={
                "claim_id": s5_case_ref,
                "payer": thiqa,
                "gross_aed": Decimal("350.00"),
                "net_aed": Decimal("350.00"),
                "status": ClaimSubmissionStatus.REJECTED,
                "submitted_at": now - timedelta(days=2),
                "acknowledged_at": now - timedelta(days=2, hours=1),
            },
        )
        Resubmission.objects.get_or_create(
            tenant=tenant,
            case=case5,
            claim_submission=sub5,
            defaults={
                "status": ResubmissionStatus.ACKNOWLEDGED,
                "corrected_decision": PreAuthDecision.APPROVE,
                "resubmission_type": ResubmissionType.CORRECTION,
                "comment": "Updated clinician license reference to match DHA active registry.",
                "submitted_at": now - timedelta(days=1),
                "resolved_at": now - timedelta(hours=12),
            },
        )
        demo_summary_rows.append((s5_case_ref, str(case5.id), "Resubmitted Ack", "Test Resubmission -> /v1/cases/{caseId}/submission/resubmit"))

        # =====================================================================
        # SCENARIO 6: DEMO-UNDERPAID-APPEAL (Reconciliation Underpaid -> Appeal Won)
        # =====================================================================
        s6_case_ref = f"{prefix}-UNDERPAID-APPEAL"
        p6, cov6 = create_patient_and_coverage("06", "Maryam Al Suwaidi", "6666666", daman, "06")
        v6, enc6, note6 = create_visit_and_encounter(p6, cov6, "Gastroenterology", "underpaid-appeal", chief_complaint="Abdominal pain, ordered ultrasound")

        cpt_99214 = DictCpt.objects.get(code="99214")
        cpt_76700 = DictCpt.objects.get(code="76700")
        case6, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s6_case_ref,
            defaults={
                "patient": p6,
                "coverage": cov6,
                "encounter": enc6,
                "visit": v6,
                "consultation_note": note6,
                "payer": daman,
                "service_summary": "Specialist consult + Abdominal Ultrasound",
                "risk_level": RiskLevel.MEDIUM,
                "readiness_score": 85,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Underpayment flagged; appeal prepared with ultrasound report.",
                "sla_minutes_remaining": 60,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.PARTIALLY_PAID,
                "status": CaseStatus.APPROVED,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case6, code_id="R07.9", defaults={"description": "Abdominal/Chest pain", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        sl6_1, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case6, activity_id="1", defaults={"code": cpt_99214, "description": "Consultation level 4", "net_aed": Decimal("250.00"), "requested_amount_aed": Decimal("250.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sl6_2, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case6, activity_id="2", defaults={"code": cpt_76700, "description": "Abdominal ultrasound", "net_aed": Decimal("600.00"), "requested_amount_aed": Decimal("600.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sub6, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case6,
            defaults={"claim_id": s6_case_ref, "payer": daman, "gross_aed": Decimal("850.00"), "net_aed": Decimal("850.00"), "status": ClaimSubmissionStatus.ACKNOWLEDGED},
        )
        rem6, _ = Remittance.objects.get_or_create(
            tenant=tenant,
            payment_reference=f"ERA-{s6_case_ref}",
            claim_submission=sub6,
            defaults={"transaction_reference": f"TX-DHPO-{s6_case_ref}", "date_settlement": today, "xml_s3_key": "era/remit6.xml", "parse_status": ParseStatus.PARSED},
        )
        rl6_1, _ = RemitLine.objects.get_or_create(
            tenant=tenant, remittance=rem6, activity_id="1", defaults={"code": "99214", "net_aed": Decimal("250.00"), "payment_amount_aed": Decimal("250.00"), "status": RemitLineStatus.MATCHED, "service_line": sl6_1}
        )
        rl6_2, _ = RemitLine.objects.get_or_create(
            tenant=tenant,
            remittance=rem6,
            activity_id="2",
            defaults={"code": "76700", "net_aed": Decimal("600.00"), "payment_amount_aed": Decimal("150.00"), "denial_code_id": "CO-151", "status": RemitLineStatus.UNDERPAID, "service_line": sl6_2, "adjustment_reason": "CO-151 Level of service not supported"},
        )
        recon6, _ = Reconciliation.objects.update_or_create(
            tenant=tenant,
            case=case6,
            defaults={
                "claim_id": s6_case_ref,
                "payer": daman,
                "billed_aed": Decimal("850.00"),
                "paid_aed": Decimal("400.00"),
                "variance_aed": Decimal("450.00"),
                "status": ReconStatus.UNDERPAID,
                "remittance": rem6,
                "investigation_status": InvestigationStatus.NONE,
            },
        )
        var6, _ = Variance.objects.get_or_create(
            tenant=tenant,
            reconciliation=recon6,
            defaults={
                "remit_line": rl6_2,
                "service_line": sl6_2,
                "amount_aed": Decimal("450.00"),
                "denial_code_id": "CO-151",
                "reason": "Genuine underpayment - level 4 consult and ultrasound supported by clinical records",
                "reason_code": VarianceReasonCode.GENUINE_UNDERPAYMENT,
                "status": VarianceStatus.INVESTIGATING,
                "owner": reviewer_user,
                "due_at": now + timedelta(days=10),
                "routed_to_appeal": True,
            },
        )
        denial6, _ = DenialCase.objects.get_or_create(
            tenant=tenant,
            case=case6,
            defaults={
                "claim_id": s6_case_ref,
                "payer": daman,
                "denial_code_id": "CO-151",
                "category": DenialCategory.AUTHORIZATION,
                "amount_aed": Decimal("450.00"),
                "deadline_at": now + timedelta(days=14),
                "winnability": Decimal("85.00"),
                "status": AppealStatus.WON,
            },
        )
        appeal6, _ = Appeal.objects.get_or_create(
            tenant=tenant,
            denial_case=denial6,
            defaults={
                "status": AppealStatus.WON,
                "drafted_by": AppealAuthor.AGENT,
                "evidence": ["Sonologist signed imaging report", "Consultation SOAP note with MDM complexity"],
                "regulatory_citation": "DHA Standard Claims Adjudication Circular 2023/04 Section 4",
                "urgency_score": Decimal("80.00"),
                "value_score": Decimal("75.00"),
                "winnability_score": Decimal("85.00"),
                "priority_score": Decimal("82.00"),
                "submitted_at": now - timedelta(days=3),
                "outcome_at": now - timedelta(hours=2),
                "recovered_aed": Decimal("450.00"),
            },
        )
        var6.appeal = appeal6
        var6.status = VarianceStatus.RECOVERED
        var6.resolved_aed = Decimal("450.00")
        var6.resolved_at = now
        var6.save()

        demo_summary_rows.append((s6_case_ref, str(case6.id), "Appeal Won / Recovered", "Test Appeals API -> /api/denials/{denial_id}/resolve"))

        # =====================================================================
        # SCENARIO 7: DEMO-WRITEOFF (Contractual Fee Adjustment / Write-Off)
        # =====================================================================
        s7_case_ref = f"{prefix}-WRITEOFF"
        p7, cov7 = create_patient_and_coverage("07", "Ahmed Al Qasimi", "7777777", daman, "07")
        v7, enc7, note7 = create_visit_and_encounter(p7, cov7, "Rheumatology", "writeoff", chief_complaint="Knee effusion aspiration / joint injection")

        cpt_20610 = DictCpt.objects.get(code="20610")
        case7, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s7_case_ref,
            defaults={
                "patient": p7,
                "coverage": cov7,
                "encounter": enc7,
                "visit": v7,
                "consultation_note": note7,
                "payer": daman,
                "service_summary": "Arthrocentesis Major Joint",
                "risk_level": RiskLevel.LOW,
                "readiness_score": 90,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Contractual rate adjustment applied per Daman fee schedule.",
                "sla_minutes_remaining": 100,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.RECONCILED,
                "status": CaseStatus.APPROVED,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case7, code_id="M17.11", defaults={"description": "Osteoarthritis right knee", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        sl7, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case7, activity_id="1", defaults={"code": cpt_20610, "description": "Arthrocentesis major joint", "net_aed": Decimal("600.00"), "requested_amount_aed": Decimal("600.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sub7, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case7,
            defaults={"claim_id": s7_case_ref, "payer": daman, "gross_aed": Decimal("600.00"), "net_aed": Decimal("600.00"), "status": ClaimSubmissionStatus.ACKNOWLEDGED},
        )
        rem7, _ = Remittance.objects.get_or_create(
            tenant=tenant,
            payment_reference=f"ERA-{s7_case_ref}",
            claim_submission=sub7,
            defaults={"transaction_reference": f"TX-DHPO-{s7_case_ref}", "date_settlement": today, "xml_s3_key": "era/remit7.xml", "parse_status": ParseStatus.PARSED},
        )
        rl7, _ = RemitLine.objects.get_or_create(
            tenant=tenant,
            remittance=rem7,
            activity_id="1",
            defaults={"code": "20610", "net_aed": Decimal("600.00"), "payment_amount_aed": Decimal("450.00"), "denial_code_id": "CO-45", "status": RemitLineStatus.UNDERPAID, "service_line": sl7, "adjustment_reason": "Contractual fee schedule limit"},
        )
        recon7, _ = Reconciliation.objects.update_or_create(
            tenant=tenant,
            case=case7,
            defaults={
                "claim_id": s7_case_ref,
                "payer": daman,
                "billed_aed": Decimal("600.00"),
                "paid_aed": Decimal("450.00"),
                "variance_aed": Decimal("150.00"),
                "status": ReconStatus.UNDERPAID,
                "remittance": rem7,
                "investigation_status": InvestigationStatus.NONE,
                "posted_at": now,
            },
        )
        Variance.objects.get_or_create(
            tenant=tenant,
            reconciliation=recon7,
            defaults={
                "remit_line": rl7,
                "service_line": sl7,
                "amount_aed": Decimal("150.00"),
                "denial_code_id": "CO-45",
                "reason": "Contractual fee schedule adjustment (CO-45)",
                "reason_code": VarianceReasonCode.CONTRACTUAL_WRITE_OFF,
                "status": VarianceStatus.WRITTEN_OFF,
                "owner": reviewer_user,
                "routed_to_appeal": False,
                "resolved_aed": Decimal("150.00"),
                "resolved_at": now,
            },
        )
        demo_summary_rows.append((s7_case_ref, str(case7.id), "Written Off", "Test Variance -> Verify NO appeal routing for contractual write-off"))

        # =====================================================================
        # SCENARIO 8: DEMO-UNMATCH-EXC (Unmatched ERA Lines & Recon Exception)
        # =====================================================================
        s8_case_ref = f"{prefix}-UNMATCH-EXC"
        p8, cov8 = create_patient_and_coverage("08", "Fatima Al Shamsi", "8888888", daman, "08")
        v8, enc8, note8 = create_visit_and_encounter(p8, cov8, "Internal Medicine", "unmatch-exc", chief_complaint="Chest pain, metabolic panel, ECG evaluation")

        cpt_93000 = DictCpt.objects.get(code="93000")
        cpt_80053 = DictCpt.objects.get(code="80053")
        case8, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s8_case_ref,
            defaults={
                "patient": p8,
                "coverage": cov8,
                "encounter": enc8,
                "visit": v8,
                "consultation_note": note8,
                "payer": daman,
                "service_summary": "Consult + ECG + CMP Lab",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 80,
                "agent_decision": AgentDecisionValue.PARTIAL,
                "agent_explanation": "Reconciliation exception opened due to extra remitted activity line.",
                "sla_minutes_remaining": 30,
                "review_status": ReviewStatus.PENDING,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.PENDING,
                "status": CaseStatus.PENDING,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case8, code_id="R07.9", defaults={"description": "Chest pain", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        sl8_1, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case8, activity_id="1", defaults={"code": cpt_99213, "description": "Consultation", "net_aed": Decimal("150.00"), "requested_amount_aed": Decimal("150.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sl8_2, _ = ServiceLine.objects.get_or_create(
            tenant=tenant, case=case8, activity_id="2", defaults={"code": cpt_93000, "description": "ECG", "net_aed": Decimal("120.00"), "requested_amount_aed": Decimal("120.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        sub8, _ = ClaimSubmission.objects.get_or_create(
            tenant=tenant,
            case=case8,
            defaults={"claim_id": s8_case_ref, "payer": daman, "gross_aed": Decimal("270.00"), "net_aed": Decimal("270.00"), "status": ClaimSubmissionStatus.ACKNOWLEDGED},
        )
        rem8, _ = Remittance.objects.get_or_create(
            tenant=tenant,
            payment_reference=f"ERA-{s8_case_ref}",
            claim_submission=sub8,
            defaults={"transaction_reference": f"TX-DHPO-{s8_case_ref}", "date_settlement": today, "xml_s3_key": "era/remit8.xml", "parse_status": ParseStatus.PARSED},
        )
        rl8_1, _ = RemitLine.objects.get_or_create(
            tenant=tenant, remittance=rem8, activity_id="1", defaults={"code": "99213", "net_aed": Decimal("150.00"), "payment_amount_aed": Decimal("150.00"), "status": RemitLineStatus.MATCHED, "service_line": sl8_1}
        )
        rl8_extra, _ = RemitLine.objects.get_or_create(
            tenant=tenant, remittance=rem8, activity_id="99", defaults={"code": "80053", "net_aed": Decimal("85.00"), "payment_amount_aed": Decimal("85.00"), "status": RemitLineStatus.UNMATCHED}
        )
        recon8, _ = Reconciliation.objects.update_or_create(
            tenant=tenant,
            case=case8,
            defaults={
                "claim_id": s8_case_ref,
                "payer": daman,
                "billed_aed": Decimal("270.00"),
                "paid_aed": Decimal("235.00"),
                "variance_aed": Decimal("35.00"),
                "status": ReconStatus.UNMATCHED,
                "remittance": rem8,
                "investigation_status": InvestigationStatus.OPEN,
            },
        )
        ReconException.objects.get_or_create(
            tenant=tenant,
            reconciliation=recon8,
            kind=ReconExceptionKind.EXTRA_REMIT_LINE,
            activity_id="99",
            defaults={"remit_line": rl8_extra, "status": ReconExceptionStatus.OPEN},
        )
        ReconException.objects.get_or_create(
            tenant=tenant,
            reconciliation=recon8,
            kind=ReconExceptionKind.MISSING_REMIT_LINE,
            activity_id="2",
            defaults={"service_line": sl8_2, "status": ReconExceptionStatus.OPEN},
        )
        demo_summary_rows.append((s8_case_ref, str(case8.id), "Recon Exception Open", "Test Recon Exception queue -> /api/claim/{claim_id}/reconciliation/exceptions"))

        # =====================================================================
        # SCENARIO 9: DEMO-EMERGENCY-BYPASS (Emergency Front Door Bypass)
        # =====================================================================
        s9_case_ref = f"{prefix}-EMERGENCY-BYPASS"
        p9, cov9 = create_patient_and_coverage("09", "Emergency Unknown Patient", "9999999", daman, "09")
        v9, enc9, note9 = create_visit_and_encounter(p9, cov9, "Emergency Department", "emergency-bypass", visit_type=VisitType.EMERGENCY, chief_complaint="High-velocity motor vehicle collision with multiple trauma")

        el9, _ = EligibilityCheck.objects.get_or_create(
            tenant=tenant,
            visit=v9,
            defaults={
                "department": "Emergency Department",
                "outcome": EligibilityOutcome.BYPASSED,
                "status": EligibilityStatus.COMPLETED,
                "verification_method": "Physician Emergency Bypass Override",
                "network_status": NetworkStatus.IN_NETWORK,
            },
        )

        cpt_99284 = DictCpt.objects.get(code="99284")
        case9, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s9_case_ref,
            defaults={
                "patient": p9,
                "coverage": cov9,
                "encounter": enc9,
                "visit": v9,
                "consultation_note": note9,
                "payer": daman,
                "service_summary": "Emergency Department Level 4 Resuscitation",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 90,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Emergency admission bypass documented and reconciled.",
                "sla_minutes_remaining": 120,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "billing_status": BillingStatus.ACKNOWLEDGED,
                "status": CaseStatus.APPROVED,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case9, code_id="S82.001A", defaults={"description": "Fracture of right patella", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        ServiceLine.objects.get_or_create(
            tenant=tenant, case=case9, activity_id="1", defaults={"code": cpt_99284, "description": "Emergency department visit level 4", "net_aed": Decimal("750.00"), "requested_amount_aed": Decimal("750.00"), "clinician_id": "DR-FAROOQ-01", "doc_ready": True}
        )
        demo_summary_rows.append((s9_case_ref, str(case9.id), "Emergency Bypassed", "Test Eligibility Bypass -> /api/eligibility/bypasses"))

        # =====================================================================
        # SCENARIO 10: DEMO-INPATIENT-DRG (Full Inpatient Stay & DRG Coding)
        # =====================================================================
        s10_case_ref = f"{prefix}-INPATIENT-DRG"
        p10, cov10 = create_patient_and_coverage("10", "Khalid Al Zaabi", "1010101", daman, "10")
        drg_0801 = DrgPricing.objects.get(irdrg_code="0801")

        stay10, _ = Stay.objects.get_or_create(
            tenant=tenant,
            patient=p10,
            coverage=cov10,
            payer="DAMAN",
            defaults={
                "admission_type": AdmissionType.ELECTIVE,
                "ward_type": WardType.PRIVATE,
                "status": StayStatus.SETTLED,
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 95,
                "drg_code": drg_0801,
                "drg_price_aed": Decimal("28500.00"),
                "los_days": 4,
                "admitted_at": now - timedelta(days=5),
                "discharged_at": now - timedelta(days=1),
                "agent_decision": StayDecision.APPROVE,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "claim_adjudication": DecisionStatus.APPROVED,
            },
        )
        AdmissionInfo.objects.get_or_create(
            tenant=tenant,
            stay=stay10,
            defaults={
                "admission_type": AdmissionType.ELECTIVE,
                "ward_type": WardType.PRIVATE,
                "admitting_diagnosis": "Severe tricompartmental osteoarthritis of right knee",
                "room_number": "402",
                "expected_los_days": 4,
                "attending_clinician_id": "DR-FAROOQ-01",
                "admission_date": now - timedelta(days=5),
            },
        )
        ConcurrentReview.objects.get_or_create(
            tenant=tenant,
            stay=stay10,
            sequence=1,
            defaults={
                "due_date": today - timedelta(days=3),
                "preparation_status": ReviewPreparationStatus.REVIEWED,
                "status": ConcurrentReviewStatus.APPROVED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "decision": StayDecision.APPROVE,
                "payer_decision": DecisionStatus.APPROVED,
                "continued_stay_justification": "Post-operative physical therapy and pain management required before safe discharge",
                "days_requested": 2,
                "days_approved": 2,
                "submitted_at": now - timedelta(days=3),
                "reviewed_at": now - timedelta(days=3, hours=2),
                "reviewer": reviewer_user,
            },
        )
        DischargeSummary.objects.get_or_create(
            tenant=tenant,
            stay=stay10,
            defaults={
                "discharge_diagnosis": "Total knee replacement right knee, successfully mobilized with walker",
                "disposition": DischargeDisposition.HOME,
                "drg_code": drg_0801,
                "actual_los_days": 4,
                "summary_text": "Patient mobilized well, wound clean, discharged on oral anticoagulation and analgesia.",
                "recorded_at": now - timedelta(days=1),
                "recorded_by": clinician_user,
            },
        )
        StayCoverage.objects.get_or_create(
            tenant=tenant,
            stay=stay10,
            defaults={"plan_name": "Daman Enhanced Inpatient", "coverage_type": "Inpatient Comprehensive", "network_status": NetworkStatus.IN_NETWORK},
        )
        demo_summary_rows.append((s10_case_ref, str(stay10.id), "Inpatient Settled", "Test Inpatient Stay & DRG Adjudication -> /api/stays/{stay_id}"))

        # =====================================================================
        # SCENARIO 11: DEMO-SHADOW-DIVERGE (AI Shadow Divergence & Trust Graduation)
        # =====================================================================
        s11_case_ref = f"{prefix}-SHADOW-DIVERGE"
        p11, cov11 = create_patient_and_coverage("11", "Hessa Al Blooshi", "1111112", daman, "11")
        v11, enc11, note11 = create_visit_and_encounter(p11, cov11, "Oncology & Infusion", "shadow-diverge", chief_complaint="Urgent chemotherapy pre-authorization check")

        case11, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s11_case_ref,
            defaults={
                "patient": p11,
                "coverage": cov11,
                "encounter": enc11,
                "visit": v11,
                "consultation_note": note11,
                "payer": daman,
                "service_summary": "Urgent Oncology Infusion",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 85,
                "agent_decision": AgentDecisionValue.DENY,
                "agent_explanation": "AI Agent recommended Deny due to missing baseline biomarker assay.",
                "sla_minutes_remaining": 60,
                "review_status": ReviewStatus.CHANGED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "status": CaseStatus.OVERRIDDEN,
            },
        )
        Diagnosis.objects.get_or_create(
            tenant=tenant, case=case11, code_id="L57.0", defaults={"description": "Oncology evaluation", "type": "Principal", "is_primary": True, "ordinal": 1}
        )
        sc11, _ = ShadowComparison.objects.get_or_create(
            tenant=tenant,
            case=case11,
            defaults={
                "human_decision": "Approve",
                "agent_decision": "Deny",
                "is_divergence": True,
                "resolved": True,
                "detected_at": now - timedelta(days=1),
            },
        )
        div11, _ = Divergence.objects.get_or_create(
            tenant=tenant,
            case=case11,
            shadow_comparison=sc11,
            agent="preauth",
            payer="DAMAN",
            defaults={"status": DivergenceStatus.RESOLVED, "detected_at": now - timedelta(days=1), "created_by": "system", "updated_by": reviewer_user.email},
        )
        res_cat = ResolutionCategory.objects.get(key="new-payer-rule")
        learned_rule, _ = Rule.objects.get_or_create(
            tenant=tenant,
            code="LEARNED-ONC-URGENT-01",
            defaults={
                "source": RuleSource.LEARNED,
                "payer": "DAMAN",
                "workflow_step": WorkflowStep.PRE_AUTHORIZATION,
                "scope": "Urgent Oncology Infusion Exception",
                "condition": "urgent_clinical_protocol == True and oncologist_signed == True",
                "handling": "Auto-approve urgent oncology initiation with 72h documentation grace period",
                "provenance": "Minted from Divergence Resolution on case " + s11_case_ref,
                "status": RuleStatus.ACTIVE,
            },
        )
        DivergenceResolution.objects.get_or_create(
            tenant=tenant,
            divergence=div11,
            defaults={
                "category": res_cat,
                "notes": "Human reviewer approved under Daman emergency oncology circular 2026. Learned rule minted.",
                "rules_engine_change": True,
                "created_rule": learned_rule,
                "resolved_by": reviewer_user,
            },
        )
        GraduationCell.objects.update_or_create(
            tenant=tenant,
            agent_id="preauth",
            payer="DAMAN",
            defaults={"mode": AgentMode.ASSIST, "accuracy": Decimal("94.50"), "cases": 150},
        )
        LearningEvent.objects.get_or_create(
            tenant=tenant,
            title="Pre-Auth Agent Trust Graduation: Promoted to Assist Mode",
            defaults={
                "date": now,
                "kind": LearningKind.GRADUATION,
                "detail": "Pre-auth agent for payer DAMAN achieved 94.5% accuracy over 150 cases and graduated from Shadow to Assist mode.",
                "impact": "Reduces human review queue by ~40% for routine prior auth",
            },
        )
        demo_summary_rows.append((s11_case_ref, str(case11.id), "Divergence Resolved", "Test AI Ops & Graduation -> /api/agents/trust-graduations"))

        # =====================================================================
        # SCENARIO 12: DEMO-RECOVERY-HICAL (Post-Payment Clawback & HICAL FWA)
        # =====================================================================
        s12_case_ref = f"{prefix}-RECOVERY-HICAL"
        p12, cov12 = create_patient_and_coverage("12", "Sultan Al Marri", "1212121", daman, "12")
        v12, enc12, note12 = create_visit_and_encounter(p12, cov12, "Outpatient Surgery", "recovery-hical", chief_complaint="Post-payment recovery audit evaluation")

        case12, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s12_case_ref,
            defaults={
                "patient": p12,
                "coverage": cov12,
                "encounter": enc12,
                "visit": v12,
                "consultation_note": note12,
                "payer": daman,
                "service_summary": "Major Joint Injection with Post-Pay Audit",
                "risk_level": RiskLevel.HIGH,
                "readiness_score": 75,
                "agent_decision": AgentDecisionValue.APPROVE,
                "agent_explanation": "Post-payment audit flagged overbilling; HICAL report filed with DHIC.",
                "sla_minutes_remaining": 60,
                "review_status": ReviewStatus.ACCEPTED,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "payment_status": PaymentStatus.PAID,
                "status": CaseStatus.APPROVED,
            },
        )
        rec_case12, _ = RecoveryCase.objects.get_or_create(
            tenant=tenant,
            case=case12,
            reason=RecoveryReason.DUPLICATE_BILLING,
            defaults={
                "subrogation_target": SubrogationTarget.THIRD_PARTY,
                "status": RecoveryStatus.UNDER_AUDIT,
                "amount_aed": Decimal("3200.00"),
                "fwa_flag": True,
                "hical_required": True,
            },
        )
        HicalReport.objects.get_or_create(
            tenant=tenant,
            recovery_case=rec_case12,
            report_ref=f"HICAL-{prefix}-2026-001",
            defaults={"submitted_to": "DHIC", "law_reference": "Law 11/2013", "filed_at": now - timedelta(days=2), "status": HicalStatus.SUBMITTED},
        )
        demo_summary_rows.append((s12_case_ref, str(case12.id), "HICAL FWA Filed", "Test Recoveries & HICAL -> /api/recoveries/"))

        # =====================================================================
        # SCENARIO 13: DEMO-COMPLAINT (Beneficiary Grievance / Complaint)
        # =====================================================================
        s13_case_ref = f"{prefix}-COMPLAINT"
        p13, cov13 = create_patient_and_coverage("13", "Reem Al Kaabi", "1313131", daman, "13")
        v13, enc13, note13 = create_visit_and_encounter(p13, cov13, "Patient Relations", "complaint", chief_complaint="Grievance regarding unexpected out-of-network copay deductible")

        case13, _ = Case.objects.get_or_create(
            tenant=tenant,
            case_ref=s13_case_ref,
            defaults={
                "patient": p13,
                "coverage": cov13,
                "encounter": enc13,
                "visit": v13,
                "consultation_note": note13,
                "payer": daman,
                "service_summary": "Disputed Copay Deductible",
                "risk_level": RiskLevel.MEDIUM,
                "readiness_score": 80,
                "agent_decision": AgentDecisionValue.PARTIAL,
                "agent_explanation": "Complaint registered through DHIC patient advocacy channel.",
                "sla_minutes_remaining": 120,
                "review_status": ReviewStatus.PENDING,
                "submission_status": SubmissionStatus.ACKNOWLEDGED,
                "status": CaseStatus.PENDING,
            },
        )
        ComplaintCase.objects.get_or_create(
            tenant=tenant,
            case=case13,
            category=ComplaintCategory.DENIAL_OF_COVERAGE,
            defaults={
                "detail": "Beneficiary disputing emergency room 20% coinsurance deduction under Enhanced Gold policy.",
                "status": ComplaintStatus.UNDER_REVIEW,
                "intake_source": ComplaintIntakeSource.DHIC,
                "deadline_at": now + timedelta(days=7),
            },
        )
        demo_summary_rows.append((s13_case_ref, str(case13.id), "Complaint Under Review", "Test Complaints API -> /api/complaints/"))

        self.stdout.write(self.style.SUCCESS("[4/8] All 13 RCM lifecycle scenarios constructed."))

        # ---------------------------------------------------------------------
        # 5. Agent Runs, AI Invocations & Model Call Traceability
        # ---------------------------------------------------------------------
        for case_ref, case_id_str, stage_label, _ in demo_summary_rows:
            if case_ref == s10_case_ref:
                continue
            case_inst = Case.objects.get(id=uuid.UUID(case_id_str))
            agent_kind = AgentKind.SUBMISSION if "SCRUB" in case_ref or "REJECT" in case_ref else AgentKind.RECONCILIATION if "RECON" in case_ref or "UNDERPAID" in case_ref or "WRITEOFF" in case_ref or "UNMATCH" in case_ref else AgentKind.ELIGIBILITY
            mil, _ = ModelInvocationLog.objects.get_or_create(
                tenant=tenant,
                agent=agent_kind,
                model=ModelId.CLAUDE_SONNET,
                prompt_version="v2.4",
                defaults={"input_tokens": 1420, "output_tokens": 380, "cached": False, "latency_ms": 620},
            )
            AgentDecision.objects.get_or_create(
                tenant=tenant,
                case=case_inst,
                agent=agent_kind,
                defaults={
                    "decision": case_inst.agent_decision,
                    "explanation": case_inst.agent_explanation,
                    "rule_cited": "MEDEXA-EAM-001",
                    "readiness_score": case_inst.readiness_score,
                    "model_invocation": mil,
                },
            )

        self.stdout.write(self.style.SUCCESS("[5/8] Agent runs, decisions, model invocations & AI ops traces seeded."))

        # ---------------------------------------------------------------------
        # 6. Audit Trail & Provenance Chains
        # ---------------------------------------------------------------------
        for case_ref, case_id_str, stage_label, _ in demo_summary_rows:
            if case_ref == s10_case_ref:
                continue
            case_inst = Case.objects.get(id=uuid.UUID(case_id_str))
            try:
                AuditEvent.objects.create(
                    tenant=tenant,
                    case=case_inst,
                    actor="Fatima Mansoor (Lead RCM Specialist)",
                    action=AuditAction.CLAIM_ASSEMBLED,
                    detail=f"Automated RCM evaluation and assembly completed for {case_ref}",
                )
                Provenance.objects.get_or_create(
                    tenant=tenant,
                    resource_type="Case",
                    resource_id=case_inst.id,
                    defaults={"source": "seed_rcm_demo", "agent": "rcm_orchestrator", "rule_ids": ["MEDEXA-EAM-001"]},
                )
            except Exception:
                pass  # DB trigger will manage hash chain on PostgreSQL

        self.stdout.write(self.style.SUCCESS("[6/8] Immutable audit events & FHIR provenance records created."))

        # ---------------------------------------------------------------------
        # 7. Analytics, KPIs & Notifications
        # ---------------------------------------------------------------------
        ImpactMetric.objects.update_or_create(
            tenant=tenant,
            period="2026-Q1",
            defaults={
                "recovered_value_aed": Decimal("148500.00"),
                "denials_prevented": 342,
                "fines_avoided_aed": Decimal("75000.00"),
                "hours_saved": Decimal("1240.5"),
            },
        )
        Notification.objects.get_or_create(
            tenant=tenant,
            user=reviewer_user,
            kind=NotificationKind.APPROVAL,
            title="Pre-Auth Required: MRI Brain (70551)",
            defaults={"detail": f"Case {s2_case_ref} approved with authorization AUTH-DAMAN-70551-01", "unread": True},
        )
        Notification.objects.get_or_create(
            tenant=tenant,
            user=reviewer_user,
            kind=NotificationKind.SLA,
            title="Underpaid Variance Flagged for Appeal",
            defaults={"detail": f"Claim {s6_case_ref} has an outstanding variance of AED 450.00", "unread": True},
        )
        DashboardSnapshot.objects.update_or_create(
            tenant=tenant,
            metric_key="clean_claim_rate",
            period="2026-Q1",
            defaults={"value": Decimal("94.200000")},
        )
        DashboardSnapshot.objects.update_or_create(
            tenant=tenant,
            metric_key="first_pass_approval_rate",
            period="2026-Q1",
            defaults={"value": Decimal("91.800000")},
        )

        self.stdout.write(self.style.SUCCESS("[7/8] Analytics, impact metrics, dashboards & user notifications populated."))

        # ---------------------------------------------------------------------
        # 8. Summary Table & Bearer JWT Minting
        # ---------------------------------------------------------------------
        self.stdout.write(self.style.MIGRATE_HEADING("\n[8/8] RCM Demo Catalog Ready! Complete Scenario Summary:\n"))
        self.stdout.write(f"{'Case Ref':<24} {'Case ID (UUID)':<38} {'Stage / Status':<24} Next Step / Focus")
        self.stdout.write("-" * 120)
        for case_ref, case_id, stage, focus in demo_summary_rows:
            self.stdout.write(f"{case_ref:<24} {case_id:<38} {stage:<24} {focus}")

        self.stdout.write("\n" + "=" * 120)

        # MINT HS256 JWT BEARER TOKEN FOR INSTANT API TESTING
        if getattr(settings, "JWT_SIGNING_SECRET", None):
            token = jwt.encode(
                {
                    "sub": reviewer_user.cognito_sub,
                    "email": reviewer_user.email,
                    "custom:tenant_id": str(tenant.id),
                    "exp": int((now + timedelta(days=7)).timestamp()),
                },
                settings.JWT_SIGNING_SECRET,
                algorithm="HS256",
            )
            self.stdout.write(self.style.MIGRATE_HEADING("Bearer Token (Required for RLS API Testing):"))
            self.stdout.write(token)
            self.stdout.write(self.style.WARNING("Pass as header: Authorization: Bearer <token above>\n"))
        else:
            self.stdout.write(self.style.WARNING("JWT_SIGNING_SECRET is not configured; set it to mint bearer tokens."))

        self.stdout.write(self.style.SUCCESS("All RCM seed data successfully generated!"))

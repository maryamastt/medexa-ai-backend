"""
Comprehensive End-to-End Unified RCM Mock Data Seeding Command.

Seeds detailed, realistic mock data for the entire Medexa Revenue Cycle
Management (RCM) structure from front-door encounter start to eligibility,
pre-authorization permutations, clinical notes, CDI queries, BRVR scrubbing,
clearinghouse submission, pending ERA states, live ERA reconciliation matching,
variances, exceptions, won/lost appeals, inpatient DRG stays, and recoveries.

Covers 25 exhaustive lifecycle scenarios under a single unified tenant:
  Group A: Pre-Auth Permutations
    1.  DEMO-PA-NOAUTH-01        - Routine OPD, No Pre-Auth required -> 100% Clean Paid
    2.  DEMO-PA-AUTO-02          - Echocardiography, Pre-Auth required -> Instant Rule Clearance
    3.  DEMO-PA-DOCREQ-03        - Brain MRI, Pre-Auth required + Missing Docs -> HITL Approved
    4.  DEMO-PA-PARTIAL-04       - Physical Therapy, 10 units requested -> 6 units approved (Partial)
    5.  DEMO-PA-DENIED-05        - Specialty Biologic Infusion, Denied (AUTH-001) -> Peer-to-Peer Appeal
    6.  DEMO-PA-EMERGENCY-06     - Emergency Appendectomy, ED Bypass -> Retrospective Auth

  Group B: Clinical, CDI & Pre-Submission Scrubbing
    7.  DEMO-CDI-BLOCK-07        - Type 2 Diabetes with Neuropathy, CDI Query open blocking billing
    8.  DEMO-SCRUB-BLOCK-08      - Dermatology lesion excision, BRVR validation blocker -> Corrected
    9.  DEMO-REJECT-RESUB-09     - Cardiology Angiography, Clearinghouse Technical Rejection -> Resubmitted

  Group C: Submitted Claims Awaiting ERA (Pending ERA)
    10. DEMO-SUBMIT-PENDING-10   - Outpatient Surgery, Claim Submitted to Payer -> Awaiting ERA
    11. DEMO-SUBMIT-PENDING-11   - Oncology Consultation, Claim Submitted to Payer -> Awaiting ERA

  Group D: Remittance (ERA) & Reconciliation Outcomes
    12. DEMO-RECON-MATCH-POST-12 - Routine Office Consult, Clean 100% Match -> Payment Posted
    13. DEMO-RECON-MATCH-READY-13- MRI Knee, Clean 100% Match -> Ready to Post Payment
    14. DEMO-UNDERPAID-WON-14    - Colonoscopy, Underpaid CO-151 -> Flag Variance -> Appeal Won & Recovered
    15. DEMO-UNDERPAID-LOST-15   - CT Chest, Underpaid MNEC-003 -> Flag Variance -> Appeal Lost
    16. DEMO-UNDERPAID-OPEN-16   - Specialist Injection, Underpaid AUTH-001 -> Appeal In Flight (Submitted)
    17. DEMO-SHORTPAID-NOCODE-17 - Orthopedic Consult, Short-Paid NO code (Payer Error) -> Investigation
    18. DEMO-WRITEOFF-CONTRACT-18- Routine Lab Panel, Contractual Write-Off CO-45 -> Written Off
    19. DEMO-UNMATCH-EXTRA-19    - General Surgery, Unmatched ERA line (Extra line in ERA) -> Exception Open
    20. DEMO-UNMATCH-MISSING-20  - Neurology 2-line procedure, Unmatched line (Missing in ERA) -> Exception Open
    21. DEMO-MULTILINE-MIXED-21  - Complex 3-Line Claim (Line 1 Paid 100%, Line 2 Underpaid, Line 3 Write-Off)

  Group E: Inpatient DRG, Recoveries & AI Governance
    22. DEMO-INPATIENT-DRG-22    - Elective Total Knee Replacement (IR-DRG 08010) -> Settled DRG tariff
    23. DEMO-INPATIENT-OUTLIER-23- Emergency ICU Stay Prolonged LOS -> High Cost Outlier Payment
    24. DEMO-SHADOW-DIVERGE-24   - AI Shadow Mode Evaluation -> Human Divergence & Override
    25. DEMO-RECOVERY-FWA-25     - Post-Payment Audit Clawback -> HICAL FWA filed with DHIC
    26. DEMO-COMPLAINT-26        - Patient Copay Dispute -> Beneficiary Grievance Logged & Resolved

Usage:
  python manage.py seed_rcm_demo
  python manage.py seed_rcm_demo --reset
  python manage.py seed_rcm_demo --prefix DEMO --tenant-slug rcm-demo --reset
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
import sys
import uuid

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import connection, transaction
from django.utils import timezone
import jwt

# Tenancy & Accounts
from apps.accounts.models import AppUser, Role, Tenant, UserRole
from apps.common.tenancy import set_tenant_context

# Common Enums & Encryption
from apps.common.encryption import encrypt, hash_value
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
    AppealAssignment,
    ComplaintCase,
    DenialCase,
    EvidenceItem,
    HicalReport,
    HicalSubmission,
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
from apps.reconciliation.services import ingest_remittance, run_reconciliation
from apps.rules.models import (
    AdmissionRule,
    BrvrRule,
    RegulatoryRule,
    ResolutionCategory,
    Rule,
    RuleVersion,
)


class Command(BaseCommand):
    help = "Seeds comprehensive unified RCM demo mock data across 26 core lifecycle scenarios."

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
        parser.add_argument(
            "--reset",
            action="store_true",
            help="Wipe all prior domain records on this tenant before reseeding.",
        )

    def handle(self, *args, **options):
        prefix = options["prefix"].strip().upper()
        tenant_slug = options["tenant_slug"].strip().lower()
        tenant_name = options["tenant_name"].strip()
        do_reset = options["reset"]

        self.stdout.write(self.style.MIGRATE_HEADING("================================================================================"))
        self.stdout.write(self.style.MIGRATE_HEADING("MEDEXA UNIFIED REVENUE CYCLE MANAGEMENT (RCM) MASTER DATA SEEDER"))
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
        now = timezone.now()
        today = now.date()

        if do_reset:
            self._wipe_tenant(tenant)
            self.stdout.write(self.style.WARNING(f"Wiped all existing records for tenant: {tenant.slug}"))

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

        # Standard Aliases
        for email, name, sub in [
            ("sara.almarri@clinic.ae", "Sara Al Marri", f"local:{tenant_slug}-sara"),
            ("recon.demo@medexa.local", "Recon Demo Reviewer", f"local:{tenant_slug}-recon-reviewer"),
            ("eligibility.qa@medexa.local", "Eligibility QA Reviewer", f"local:{tenant_slug}-elig-reviewer"),
        ]:
            AppUser.objects.get_or_create(
                email=email,
                tenant=tenant,
                defaults={"display_name": name, "cognito_sub": sub, "status": UserStatus.ACTIVE},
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
            "70553": ("MRI Brain with and without contrast", "Radiology"),
            "73721": ("MRI Knee without contrast", "Radiology"),
            "71260": ("Computed tomography, thorax, with contrast material", "Radiology"),
            "76700": ("Ultrasound abdominal, complete", "Radiology"),
            "85025": ("Complete Blood Count (CBC) with automated differential", "Laboratory"),
            "80053": ("Comprehensive Metabolic Panel", "Laboratory"),
            "93000": ("Electrocardiogram (ECG) 12-lead with interpretation", "Cardiology"),
            "93306": ("Echocardiography complete with Doppler", "Cardiology"),
            "45378": ("Diagnostic colonoscopy, flexible", "Endoscopy"),
            "20610": ("Arthrocentesis, aspiration and/or injection major joint", "Surgery"),
            "29881": ("Arthroscopy, knee, surgical; with meniscectomy", "Surgery"),
            "27447": ("Total knee replacement / reconstruction", "Surgery"),
            "17000": ("Destruction premalignant lesion, first lesion", "Dermatology"),
            "97110": ("Therapeutic procedure, 1 or more areas, each 15 minutes", "Physical Therapy"),
            "96413": ("Chemotherapy administration, intravenous infusion technique", "Oncology"),
            "99232": ("Subsequent hospital care, per day, for evaluation and management", "Inpatient"),
        }
        for code, (desc, group) in cpt_codes.items():
            DictCpt.objects.get_or_create(code=code, defaults={"description": desc, "group_name": group, "active": True})

        icd_codes = {
            "M17.11": "Unilateral primary osteoarthritis, right knee",
            "M17.12": "Unilateral primary osteoarthritis, left knee",
            "M23.22": "Derangement of meniscus due to old tear, right knee",
            "E11.9": "Type 2 diabetes mellitus without complications",
            "E11.40": "Type 2 diabetes mellitus with diabetic neuropathy, unspecified",
            "I10": "Essential (primary) hypertension",
            "I25.10": "Atherosclerotic heart disease of native coronary artery",
            "R07.9": "Chest pain, unspecified",
            "M54.5": "Low back pain, unspecified",
            "S82.001A": "Unspecified fracture of right patella, initial encounter",
            "L57.0": "Actinic keratosis",
            "G43.909": "Migraine, unspecified, not intractable",
            "J06.9": "Acute upper respiratory infection, unspecified",
            "K35.80": "Unspecified acute appendicitis",
            "A41.9": "Sepsis, unspecified organism",
        }
        for code, desc in icd_codes.items():
            DictIcd10cm.objects.get_or_create(code=code, defaults={"description": desc, "active": True})

        denial_codes = {
            "CO-151": ("Payment adjusted because submitted info does not support this level of service", DenialFamily.CODE),
            "CO-45": ("Charge exceeds fee schedule/maximum allowable contracted fee arrangement", DenialFamily.PRCE),
            "AUTH-001": ("Prior authorization required but not obtained", DenialFamily.AUTH),
            "AUTH-005": ("Service provided is inconsistent with authorized service parameters", DenialFamily.AUTH),
            "MNEC-001": ("Service not deemed medically necessary based on clinical criteria", DenialFamily.MNEC),
            "MNEC-003": ("Service is not clinically indicated based on good clinical practice", DenialFamily.MNEC),
            "MNEC-004": ("Supporting documentation missing from medical record", DenialFamily.MNEC),
            "CODE-004": ("Service line procedure code incompatible with primary diagnosis code", DenialFamily.CODE),
            "CODE-012": ("Encounter type inconsistent with service(s) / diagnosis", DenialFamily.CODE),
            "ELIG-002": ("Patient insurance coverage inactive/lapsed on date of service", DenialFamily.ELIG),
            "BENX-001": ("Annual maximum benefit limit exceeded", DenialFamily.BENX),
            "BENX-005": ("Annual benefit sublimit amount exceeded", DenialFamily.BENX),
            "COPY-001": ("Deductible / co-pay not collected from member", DenialFamily.COPY),
            "NCOV-002": ("Pre-existing conditions are not covered during waiting period", DenialFamily.NCOV),
            "PRCE-002": ("Payer pricing / contractual fee schedule tariff error", DenialFamily.PRCE),
            "EMG-01": ("Non-network emergency treatment - payment withheld pending review", DenialFamily.BENX),
            "DRG-001": ("Incorrect DRG assignment / Grouper classification discrepancy", DenialFamily.DRG),
        }
        for code, (desc, fam) in denial_codes.items():
            is_fwa = fam == DenialFamily.PRCE or code in ("PRCE-002", "CODE-004")
            ev_cat = "CLINICAL_JUSTIFICATION" if fam == DenialFamily.MNEC else "AUTH_ATTACHMENT" if fam == DenialFamily.AUTH else "CONTRACT_TARIFF" if fam == DenialFamily.PRCE else "POLICY_SCHEDULE"
            DenialCode.objects.update_or_create(
                code=code,
                defaults={
                    "description": desc,
                    "family": fam,
                    "evidence_category": ev_cat,
                    "fwa_flag": is_fwa,
                    "payer_specific_note": f"DHA Standard Rule for {code}",
                    "effective_from": today - timedelta(days=365),
                },
            )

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
        DrgPricing.objects.get_or_create(
            irdrg_code="0402",
            defaults={
                "description": "Severe Sepsis with Prolonged Mechanical Ventilation",
                "base_price_aed": Decimal("64000.00"),
                "relative_weight": Decimal("5.120"),
                "avg_los_days": 9,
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

        self.stdout.write(self.style.SUCCESS("[2/8] Master dictionaries, codes, regulations & BRVR rules seeded."))

        # ---------------------------------------------------------------------
        # 3. Payers, TPAs and Payer Intelligence
        # ---------------------------------------------------------------------
        daman, _ = Payer.objects.get_or_create(
            payer_code="DAMAN",
            defaults={"name": "National Health Insurance Company (Daman)", "license": "INS-DAMAN-001", "type": PayerType.INSURANCE},
        )
        enaya, _ = Payer.objects.get_or_create(
            payer_code="ENAYA",
            defaults={"name": "Dubai Government Enaya Scheme", "license": "GOV-ENAYA-001", "type": PayerType.GOVERNMENT},
        )
        sukoon, _ = Payer.objects.get_or_create(
            payer_code="SUKOON",
            defaults={"name": "Sukoon Insurance (Oman Insurance Company)", "license": "INS-SUKOON-003", "type": PayerType.INSURANCE},
        )
        neuron, _ = Payer.objects.get_or_create(
            payer_code="NEURON",
            defaults={"name": "Neuron Health Services", "license": "TPA-NEURON-001", "type": PayerType.INSURANCE},
        )
        nextcare, _ = Payer.objects.get_or_create(
            payer_code="NEXTCARE",
            defaults={"name": "NextCare Insurance Management", "license": "INS-NEXTCARE-002", "type": PayerType.INSURANCE},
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
        # 4. Helpers for Entity Generation
        # ---------------------------------------------------------------------
        now = timezone.now()
        today = timezone.localdate()

        def make_patient(idx: str, full_name: str, eid_digits: str) -> Patient:
            eid_plain = f"784-1988-{eid_digits}-1"
            mrn = f"MRN-{prefix}-{idx}"
            patient, created = Patient.objects.get_or_create(
                tenant=tenant,
                mrn=mrn,
                defaults={
                    "date_of_birth": date(1988, 5, 14),
                    "gender": Gender.MALE if any(n in full_name for n in ["Omar", "Tariq", "Ahmed", "Zayed", "Khalid", "Salem", "Rashid", "Hassan", "Yousef", "Saif", "Mansour"]) else Gender.FEMALE,
                    "nationality": "ARE",
                    "contact_email": f"{idx.lower()}@patient.medexa.ae",
                    "city": "Dubai",
                    "emirates_id_hash": hash_value(eid_plain),
                    "emirates_id_enc": encrypt(eid_plain),
                    "full_name_enc": encrypt(full_name),
                    "passport_number_enc": encrypt(f"N{eid_digits[:7]}"),
                    "contact_phone_enc": encrypt("+971501234567"),
                },
            )
            if not created and not patient.get_full_name():
                patient.set_emirates_id(eid_plain)
                patient.set_full_name(full_name)
                patient.set_passport_number(f"N{eid_digits[:7]}")
                patient.set_contact_phone("+971501234567")
                patient.save()
            return patient

        def make_coverage(patient: Patient, payer_obj: Payer, idx: str) -> Coverage:
            cov, created = Coverage.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                payer=payer_obj,
                member_id_hash=hash_value(f"MEM-{prefix}-{idx}"),
                defaults={
                    "tpa": tpa_nas,
                    "plan_name": f"{payer_obj.name} Gold Comprehensive",
                    "coverage_type": "Comprehensive Comprehensive Healthcare Plan",
                    "network_status": NetworkStatus.IN_NETWORK,
                    "effective_from": today - timedelta(days=180),
                    "effective_to": today + timedelta(days=185),
                    "deductible_aed": Decimal("500.00"),
                    "deductible_remaining_aed": Decimal("0.00"),
                    "referral_required": False,
                    "status": CoverageStatus.ACTIVE,
                    "package_name_id": "ENHANCED-GOLD",
                },
            )
            if created:
                cov.set_member_id(f"MEM-{prefix}-{idx}")
                cov.set_policy_number(f"POL-MEDEXA-{idx}")
                cov.save()
            return cov

        def make_visit_encounter_note(patient: Patient, coverage: Coverage, dept: str, visit_type: str = VisitType.WALK_IN, complaint: str = "Clinical evaluation"):
            visit, _ = Visit.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                department=dept,
                defaults={
                    "facility_id": "FAC-DUBAI-MAIN",
                    "visit_type": visit_type,
                    "coverage": coverage,
                    "checked_in_at": now - timedelta(hours=4),
                    "checked_in_by": reviewer_user,
                    "eligibility_state": EligibilityOutcome.ELIGIBLE,
                },
            )
            visit.set_emirates_id(patient.get_emirates_id())
            visit.save()

            encounter, _ = Encounter.objects.get_or_create(
                tenant=tenant,
                patient=patient,
                facility_id="FAC-DUBAI-MAIN",
                clinician_id="DR-FAROOQ-01",
                defaults={
                    "encounter_type": EncounterType.OUTPATIENT if visit_type != VisitType.EMERGENCY else EncounterType.EMERGENCY,
                    "start_at": now - timedelta(hours=3, minutes=30),
                    "end_at": now - timedelta(hours=3),
                },
            )
            encounter.set_presenting_complaint(complaint)
            encounter.save()

            note, _ = ConsultationNote.objects.get_or_create(
                tenant=tenant,
                visit=visit,
                encounter=encounter,
                defaults={
                    "note_kind": NoteKind.CONSULTATION,
                    "status": NoteStatus.SIGNED,
                    "signed_at": now - timedelta(hours=2, minutes=50),
                    "signed_by": clinician_user,
                    "signer_licence_id": "DHA-MD-88392",
                    "content_hash": b"medexa_verified_note_sig_hash",
                },
            )

            for sec_kind, body in [
                (NoteSectionKind.CHIEF_COMPLAINT, complaint),
                (NoteSectionKind.HPI, "Patient presents with symptoms for several days. Exam shows localized findings."),
                (NoteSectionKind.MDM, "Clinical decision making: Plan diagnostic and therapeutic steps."),
            ]:
                sec, _ = NoteSection.objects.get_or_create(
                    tenant=tenant, note=note, section=sec_kind, defaults={"authored_by": clinician_user, "ai_assisted": True}
                )
                sec.set_body(body)
                sec.save()

            return visit, encounter, note

        def _category_for_code(code: str) -> str:
            u = (code or "").upper()
            if u.startswith("AUTH"):
                return DenialCategory.AUTHORIZATION
            if u.startswith("MNEC"):
                return DenialCategory.MEDICAL_NECESSITY
            if u.startswith("PRCE") or u.startswith("BENX"):
                return DenialCategory.BENEFIT_LIMIT
            return DenialCategory.CODING

        def make_appeal_package(
            *,
            case_obj,
            claim_id_str,
            payer_obj,
            denial_code_str,
            amount_val,
            appeal_status,
            scenario_name,
        ):
            root_cause_val = (
                DenialFamily.AUTH if "AUTH" in denial_code_str
                else DenialFamily.CODE if ("CODE" in denial_code_str or denial_code_str == "CO-151")
                else DenialFamily.MNEC if "MNEC" in denial_code_str
                else DenialFamily.PRCE
            )
            is_won = appeal_status == AppealStatus.WON
            is_lost = appeal_status == AppealStatus.LOST

            urgency = Decimal("88.00") if not is_won and not is_lost else Decimal("10.00")
            winnability = Decimal("92.50") if is_won else Decimal("35.00") if is_lost else Decimal("78.00")
            priority = Decimal("89.40") if is_won else Decimal("42.00") if is_lost else Decimal("84.20")
            recovered = amount_val if is_won else Decimal("0.00")
            appeal_cost = Decimal("100.00")
            roi = Decimal(str(round(((recovered - appeal_cost) / appeal_cost) * 100, 2))) if is_won else Decimal("-100.00") if is_lost else Decimal("0.00")
            resolution_days = 11 if (is_won or is_lost) else None
            outcome_date = now - timedelta(hours=1) if (is_won or is_lost) else None

            denial_case_rec, _ = DenialCase.objects.update_or_create(
                tenant=tenant,
                case=case_obj,
                claim_id=claim_id_str,
                defaults={
                    "payer": payer_obj,
                    "denial_code_id": denial_code_str,
                    "root_cause": root_cause_val,
                    "amount_aed": amount_val,
                    "value_at_stake": amount_val,
                    "winnability": winnability,
                    "urgency_score": urgency,
                    "winnability_score": winnability,
                    "priority_rank": priority,
                    "impact_roi": roi,
                    "time_to_resolution": resolution_days,
                    "outcome_status": "WON" if is_won else "LOST" if is_lost else "PENDING",
                    "outcome_amount": recovered,
                    "decided_at": outcome_date,
                    "submitted_at": now - timedelta(days=14),
                    "deadline_at": now + timedelta(days=16),
                    "status": appeal_status,
                },
            )

            appeal_letter = f"""
To Whom It May Concern at {payer_obj.name},

RE: FORMAL REVENUE RECOVERY APPEAL FOR CLAIM {claim_id_str} ({case_obj.case_ref})
Service: {scenario_name}
Disputed Reason: Denial / Underpayment Code {denial_code_str}
Disputed Amount: AED {amount_val}

We are writing on behalf of Medexa Regional Medical Center to appeal the adjudication outcome on the above-referenced claim.
Upon comprehensive re-scrub and clinical review of the patient's medical records:
1. All rendered services satisfy DHA Healthcare Guidelines and applicable clinical criteria.
2. Treatment plan and clinical indications were fully validated by the attending consultant physician.
3. Relevant authorization numbers and policy fee schedule tariffs are attached as supporting evidence.

We respectfully request full reprocessing and payment release in the amount of AED {amount_val}.

Sincerely,
Medexa AI Denial Management & Recovery Team
""".strip()

            appeal_rec, _ = Appeal.objects.update_or_create(
                tenant=tenant,
                denial_case=denial_case_rec,
                defaults={
                    "status": appeal_status,
                    "drafted_by": AppealAuthor.AGENT,
                    "appeal_draft": appeal_letter,
                    "recovered_aed": recovered,
                    "urgency_score": urgency,
                    "winnability_score": winnability,
                    "priority_score": priority,
                    "impact_roi": roi,
                    "time_to_resolution": resolution_days,
                    "outcome_at": outcome_date,
                    "submitted_at": now - timedelta(days=14),
                    "evidence": [{"type": "CLINICAL"}, {"type": "REGULATORY"}, {"type": "COVERAGE"}],
                },
            )

            # 3 Rich Evidence Items (Clinical, Regulatory, Coverage)
            EvidenceItem.objects.update_or_create(
                tenant=tenant,
                denial_case=denial_case_rec,
                evidence_type="CLINICAL",
                source_type="ENCOUNTER",
                defaults={
                    "citation": f"Consultation note & clinical exam report for {case_obj.case_ref} (Attending: Dr. Tariq Farooq)",
                    "relevance_score": Decimal("94.00"),
                    "extracted_at": now - timedelta(hours=3),
                },
            )
            EvidenceItem.objects.update_or_create(
                tenant=tenant,
                denial_case=denial_case_rec,
                evidence_type="REGULATORY",
                source_type="RULE",
                defaults={
                    "citation": f"DHA Health Insurance Directive & Fee Schedule Rule for {denial_code_str}",
                    "relevance_score": Decimal("88.50"),
                    "extracted_at": now - timedelta(hours=3),
                },
            )
            EvidenceItem.objects.update_or_create(
                tenant=tenant,
                denial_case=denial_case_rec,
                evidence_type="COVERAGE",
                source_type="POLICY",
                defaults={
                    "citation": f"Active Gold Network Coverage Certificate #{case_obj.coverage.get_policy_number() if case_obj.coverage else 'POL-ACTIVE'}",
                    "relevance_score": Decimal("91.00"),
                    "extracted_at": now - timedelta(hours=3),
                },
            )

            # Skill-Based Queue Assignment (WP-96)
            assign_reason = (
                "Routed to Pre-Auth Specialist" if "AUTH" in denial_code_str
                else "Routed to Senior Coding Reviewer" if ("CODE" in denial_code_str or denial_code_str == "CO-151")
                else "Routed to Medical Necessity Clinical Lead" if "MNEC" in denial_code_str
                else "Routed to Payer Tariff Recovery Desk"
            )
            AppealAssignment.objects.update_or_create(
                tenant=tenant,
                denial_case=denial_case_rec,
                assigned_reviewer_id=reviewer_user.id,
                defaults={
                    "assignment_reason": assign_reason,
                    "status": "APPROVED" if is_won else "REJECTED" if is_lost else "ASSIGNED",
                },
            )
            return denial_case_rec, appeal_rec

        self.stdout.write(self.style.MIGRATE_HEADING("\n[4/8] Building all 26 RCM Lifecycle Test Scenarios..."))

        # ---------------------------------------------------------------------
        # SCENARIOS SPECIFICATIONS
        # ---------------------------------------------------------------------
        # Format:
        # (case_suffix, patient_name, payer, cpt_code, billed, paid, preauth_mode, recon_mode, denial_code, desc)
        specs = [
            # Group A: Pre-Auth Matrix
            ("PA-NOAUTH-01", "Fatima Al Mansouri", daman, "99213", "350.00", "350.00", "not_required", "posted", None, "OPD Visit - No Preauth - Clean Paid"),
            ("PA-AUTO-02", "Ahmed Al Suwaidi", enaya, "93306", "1450.00", "1450.00", "auto_approved", "matched", None, "Echocardiography - Preauth Auto Approved - Clean Match"),
            ("PA-DOCREQ-03", "Mariam Al Balushi", sukoon, "70551", "2800.00", "2800.00", "doc_required", "matched", None, "MRI Brain - Preauth Missing Docs Approved - Clean Match"),
            ("PA-PARTIAL-04", "Khalid Al Hosani", neuron, "97110", "1200.00", "720.00", "partial", "partial", "AUTH-005", "Physical Therapy - Preauth Partial (6/10 units) - Partial Paid"),
            ("PA-DENIED-05", "Aisha Al Zaabi", nextcare, "96413", "5400.00", "0.00", "denied", "no_era", "AUTH-001", "Biologic Infusion - Preauth Denied (AUTH-001) - Peer-to-Peer Appeal"),
            ("PA-EMERGENCY-06", "Yousef Al Shamsi", daman, "99284", "1800.00", "1800.00", "emergency_bypass", "matched", None, "Emergency Appendectomy - ED Bypass - Retrospective Auth"),

            # Group B: Clinical, CDI & Scrubbing Blockers
            ("CDI-BLOCK-07", "Noora Al Mazrouei", enaya, "99215", "650.00", "0.00", "not_required", "cdi_block", None, "Type 2 Diabetes - CDI Query Open Blocks Assembly"),
            ("SCRUB-BLOCK-08", "Salem Al Mehiri", daman, "17000", "780.00", "780.00", "not_required", "scrub_corrected", None, "Dermatology Lesion - BRVR Scrub Blocked & Corrected"),
            ("REJECT-RESUB-09", "Shaikha Al Qassimi", neuron, "93000", "450.00", "450.00", "not_required", "resubmitted", None, "Cardiology ECG - Clearinghouse Reject & Resubmitted"),

            # Group C: Submitted Claims Awaiting ERA (Pending ERA)
            ("SUBMIT-PENDING-10", "Rashid Al Falasi", sukoon, "29881", "6800.00", "0.00", "auto_approved", "pending_era", None, "Knee Arthroscopy - Submitted - Awaiting Remittance (Pending ERA)"),
            ("SUBMIT-PENDING-11", "Maitha Al Rumaithi", enaya, "99214", "480.00", "0.00", "not_required", "pending_era", None, "Oncology Consult - Submitted - Awaiting Remittance (Pending ERA)"),

            # Group D: Remittance & Reconciliation Outcomes
            ("RECON-MATCH-POST-12", "Hamad Al Muhairi", nextcare, "99213", "350.00", "350.00", "not_required", "posted", None, "Routine Office Visit - Clean 100% Match - Payment Posted"),
            ("RECON-MATCH-READY-13", "Latifa Al Mansoori", daman, "73721", "1850.00", "1850.00", "auto_approved", "matched", None, "MRI Knee - Clean 100% Match - Ready to Post"),
            ("UNDERPAID-WON-14", "Tariq Al Nuaimi", sukoon, "45378", "3450.00", "2760.00", "auto_approved", "underpaid", "CO-151", "Colonoscopy - Underpaid CO-151 - Appeal Won & Recovered"),
            ("UNDERPAID-LOST-15", "Alia Al Junaibi", neuron, "71260", "2240.00", "1790.00", "auto_approved", "underpaid_lost", "MNEC-003", "CT Chest - Underpaid MNEC-003 - Appeal Lost"),
            ("UNDERPAID-OPEN-16", "Mansour Al Ali", enaya, "20610", "1650.00", "1250.00", "auto_approved", "underpaid_open", "AUTH-001", "Joint Injection - Underpaid AUTH-001 - Appeal In Flight"),
            ("SHORTPAID-NOCODE-17", "Wadha Al Dhaheri", daman, "99214", "540.00", "486.00", "not_required", "short_paid", None, "Orthopedic Consult - Short Paid NO Code - Payer Error Flagged"),
            ("WRITEOFF-CONTRACT-18", "Hassan Al Farsi", nextcare, "80053", "450.00", "400.00", "not_required", "write_off", "CO-45", "Routine Lab Panel - Contract Write-Off CO-45 - Written Off"),
            ("UNMATCH-EXTRA-19", "Reem Al Hashimi", neuron, "99213", "350.00", "350.00", "not_required", "unmatch_extra", None, "General Consult - Extra Line in ERA - Recon Exception Open"),
            ("UNMATCH-MISSING-20", "Saif Al Dhaheri", sukoon, "70553", "3110.00", "1980.00", "auto_approved", "unmatch_missing", None, "Brain MRI 2-Line - Missing in ERA - Recon Exception Open"),
            ("MULTILINE-MIXED-21", "Omar Haddad", daman, "99214", "2250.00", "1750.00", "auto_approved", "mixed_multiline", "AUTH-001", "Complex 3-Line Claim - Line 1 Paid, Line 2 Underpaid, Line 3 Writeoff"),

            # Group E: Inpatient DRG, Recoveries & Governance
            ("INPATIENT-DRG-22", "Layla Nasser", sukoon, "27447", "28500.00", "28500.00", "inpatient_auth", "matched", None, "Total Knee Replacement - Inpatient DRG 08010 - Settled DRG Tariff"),
            ("INPATIENT-OUTLIER-23", "Yusuf Rahman", enaya, "99232", "64000.00", "64000.00", "inpatient_auth", "matched", None, "Severe Sepsis ICU Stay - Prolonged LOS - DRG High Cost Outlier"),
            ("SHADOW-DIVERGE-24", "Fatima Zayed", daman, "99214", "480.00", "480.00", "not_required", "matched", None, "Endocrinology Consult - AI Shadow Divergence Recorded"),
            ("RECOVERY-FWA-25", "Karim Saleh", daman, "96413", "12400.00", "12400.00", "auto_approved", "recovery_fwa", None, "Oncology Injection - Post-Payment Audit Clawback - HICAL FWA Filed"),
            ("COMPLAINT-26", "Noura Khalifa", enaya, "99213", "350.00", "350.00", "not_required", "complaint", None, "Cardiology OPD - Patient Copay Dispute - Grievance Resolved"),
        ]

        for i, (case_suffix, patient_name, payer_obj, cpt_str, billed_str, paid_str, pa_mode, recon_mode, denial_code_str, scenario_desc) in enumerate(specs):
            case_ref = f"{prefix}-{case_suffix}"
            patient = make_patient(f"{i+1:02d}", patient_name, f"{1000000 + i:07d}")
            coverage = make_coverage(patient, payer_obj, f"{i+1:02d}")
            dept = "Inpatient" if "INPATIENT" in case_suffix else "Emergency" if "EMERGENCY" in case_suffix else "General OPD"
            vtype = VisitType.EMERGENCY if "EMERGENCY" in case_suffix else VisitType.SCHEDULED if "INPATIENT" in case_suffix else VisitType.WALK_IN
            visit, encounter, note = make_visit_encounter_note(patient, coverage, dept, vtype, scenario_desc)

            cpt_obj = DictCpt.objects.get(code=cpt_str)

            so_auth_req = AuthRequirement.NOT_REQUIRED if pa_mode == "not_required" else AuthRequirement.REQUIRED
            so, _ = ServiceOrder.objects.get_or_create(
                tenant=tenant,
                visit=visit,
                encounter=encounter,
                note=note,
                code=cpt_obj,
                defaults={
                    "description": cpt_obj.description,
                    "ordered_by": clinician_user,
                    "ordered_at": now - timedelta(hours=3),
                    "auth_requirement": so_auth_req,
                    "release_state": OrderReleaseState.RELEASED if so_auth_req == AuthRequirement.NOT_REQUIRED else OrderReleaseState.BLOCKED,
                },
            )

            auth_req = None
            if pa_mode != "not_required":
                auth_decision = DecisionStatus.APPROVED if pa_mode in ("auto_approved", "emergency_bypass", "inpatient_auth") else DecisionStatus.PARTIALLY_APPROVED if pa_mode == "partial" else DecisionStatus.DENIED if pa_mode == "denied" else DecisionStatus.APPROVED
                auth_req, _ = AuthorizationRequest.objects.get_or_create(
                    tenant=tenant,
                    service_order=so,
                    defaults={
                        "requirement": AuthRequirement.REQUIRED,
                        "review_status": ReviewStatus.ACCEPTED if pa_mode != "denied" else ReviewStatus.CHANGED,
                        "submission_status": SubmissionStatus.ACKNOWLEDGED,
                        "payer_decision": auth_decision,
                        "approval_likelihood": 95 if auth_decision == DecisionStatus.APPROVED else 40,
                        "top_factors": ["Clinical notes complete", "Prior therapy documented"],
                    },
                )
                so.auth_request = auth_req
                if auth_decision in (DecisionStatus.APPROVED, DecisionStatus.PARTIALLY_APPROVED):
                    so.authorization_number = f"AUTH-{payer_obj.payer_code}-{so.id.hex[:6].upper()}"
                    so.release_state = OrderReleaseState.RELEASED
                else:
                    so.release_state = OrderReleaseState.BLOCKED
                so.save()

            # Case
            case, _ = Case.objects.get_or_create(
                tenant=tenant,
                case_ref=case_ref,
                defaults={
                    "patient": patient,
                    "coverage": coverage,
                    "encounter": encounter,
                    "visit": visit,
                    "consultation_note": note,
                    "payer": payer_obj,
                    "service_summary": scenario_desc,
                    "workflow_step": WorkflowStep.PRE_AUTHORIZATION if pa_mode != "not_required" else WorkflowStep.ELIGIBILITY,
                    "risk_level": RiskLevel.LOW if recon_mode in ("posted", "matched") else RiskLevel.HIGH if "UNDERPAID" in case_suffix or pa_mode == "denied" else RiskLevel.MEDIUM,
                    "readiness_score": 95 if recon_mode in ("posted", "matched") else 75,
                    "agent_decision": AgentDecisionValue.APPROVE if recon_mode not in ("underpaid", "underpaid_lost", "underpaid_open") else AgentDecisionValue.PARTIAL,
                    "agent_explanation": f"Processed via Medexa RCM pipeline for {scenario_desc}",
                    "sla_minutes_remaining": 120,
                    "review_status": ReviewStatus.ACCEPTED,
                    "submission_status": SubmissionStatus.ACKNOWLEDGED if recon_mode != "no_era" else SubmissionStatus.READY,
                    "billing_status": BillingStatus.ACKNOWLEDGED if recon_mode != "pending_era" else BillingStatus.SUBMITTED,
                    "payment_status": PaymentStatus.PAID if recon_mode == "posted" else PaymentStatus.PARTIALLY_PAID if "UNDERPAID" in case_suffix or recon_mode == "partial" else PaymentStatus.PENDING,
                    "status": CaseStatus.APPROVED,
                },
            )

            # Primary Diagnosis
            diag_code = "M17.11" if "Knee" in scenario_desc or "KNEE" in case_suffix else "E11.9" if "Diabetes" in scenario_desc else "I10" if "Hypertension" in scenario_desc or "Cardiology" in scenario_desc else "K35.80" if "Appendicitis" in scenario_desc else "M54.5"
            Diagnosis.objects.get_or_create(
                tenant=tenant, case=case, code_id=diag_code, defaults={"description": "Primary diagnosis", "type": "Principal", "is_primary": True, "ordinal": 1}
            )

            # Service Lines
            sl1, _ = ServiceLine.objects.get_or_create(
                tenant=tenant,
                case=case,
                activity_id="1",
                defaults={
                    "code": cpt_obj,
                    "description": cpt_obj.description,
                    "net_aed": Decimal(billed_str),
                    "requested_amount_aed": Decimal(billed_str),
                    "clinician_id": "DR-FAROOQ-01",
                    "doc_ready": True,
                },
            )

            # -----------------------------------------------------------------
            # Eligibility Verification & Structured Benefits Snapshot
            # -----------------------------------------------------------------
            el_outcome = EligibilityOutcome.NOT_ELIGIBLE if pa_mode == "denied" else EligibilityOutcome.ELIGIBLE
            el_check, _ = EligibilityCheck.objects.get_or_create(
                tenant=tenant,
                visit=visit,
                defaults={
                    "case": case,
                    "coverage": coverage,
                    "department": dept,
                    "outcome": el_outcome,
                    "status": EligibilityStatus.COMPLETED,
                    "verification_method": "ELECTRONIC_EDI",
                    "network_status": NetworkStatus.IN_NETWORK,
                    "effective_from": coverage.effective_from,
                    "effective_to": coverage.effective_to,
                    "deductible_aed": Decimal("500.00"),
                    "deductible_remaining_aed": Decimal("0.00"),
                    "referral_required": False,
                    "auth_required": pa_mode != "not_required",
                    "confidence_score": 0.98,
                    "requested_cpt_code": cpt_str,
                    "service_description": cpt_obj.description,
                    "benefit_category": cpt_obj.group_name or "General Medical Care",
                    "explanation": f"Electronic eligibility verified with {payer_obj.name} under plan {coverage.plan_name}.",
                    "is_current": True,
                },
            )
            el_check.case = case
            el_check.save()

            # 4 Traceable Verification Checks
            for chk_type, res_val, dtl in [
                (EligibilityCheckType.MEMBERSHIP, EligibilityItemResult.PASS, "Active member policy confirmed"),
                (EligibilityCheckType.COVERAGE_VALIDITY, EligibilityItemResult.PASS, f"Policy valid through {coverage.effective_to}"),
                (EligibilityCheckType.DEMOGRAPHIC_MATCH, EligibilityItemResult.PASS, "Emirates ID and DOB match payer registry"),
                (
                    EligibilityCheckType.PROCEDURE_COVERAGE,
                    EligibilityItemResult.FAIL if pa_mode == "denied" else EligibilityItemResult.PASS,
                    "Service covered under policy schedule" if pa_mode != "denied" else "Non-covered service tier / restriction",
                ),
            ]:
                EligibilityCheckItem.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    check_type=chk_type,
                    defaults={
                        "result": res_val,
                        "detail": dtl,
                        "rule_text": f"Rule DHPO-ELIG-{chk_type.upper()}",
                    },
                )

            # Structured Point-In-Time Benefits (Per CPT / Category)
            if case_suffix == "MULTILINE-MIXED-21":
                # Multi-CPT Scenario: 3 CPT codes with Partial & Mixed Coverage
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category="Outpatient Specialist Consultation (CPT 99214)",
                    defaults={
                        "covered": True,
                        "copay_aed": Decimal("50.00"),
                        "coinsurance_pct": Decimal("0.00"),
                        "limit_aed": Decimal("5000.00"),
                        "remaining_aed": Decimal("4200.00"),
                        "note": "Covered in full with standard AED 50.00 specialist copay",
                        "source_reference": f"BEN-99214-{prefix}",
                    },
                )
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category="Diagnostic Pathology & Chemistry (CPT 80053)",
                    defaults={
                        "covered": True,
                        "copay_aed": Decimal("0.00"),
                        "coinsurance_pct": Decimal("20.00"),
                        "limit_aed": Decimal("2500.00"),
                        "remaining_aed": Decimal("1400.00"),
                        "note": "Covered with 20% coinsurance under diagnostic tier limit",
                        "source_reference": f"BEN-80053-{prefix}",
                    },
                )
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category="Elective Wellness & Screening (CPT 71045)",
                    defaults={
                        "covered": False,
                        "copay_aed": Decimal("0.00"),
                        "coinsurance_pct": Decimal("0.00"),
                        "note": "Policy exclusion: Elective screening not covered — Patient Self-Pay",
                        "source_reference": f"BEN-71045-{prefix}",
                    },
                )
            elif case_suffix == "PA-PARTIAL-04":
                # Scenario 04: Partial sessions covered up to benefit cap
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category="Physical Medicine & Rehabilitation (CPT 97110)",
                    defaults={
                        "covered": True,
                        "copay_aed": Decimal("30.00"),
                        "coinsurance_pct": Decimal("10.00"),
                        "limit_aed": Decimal("2000.00"),
                        "remaining_aed": Decimal("1200.00"),
                        "note": "Partially covered: 6 sessions approved, remaining sessions exceed cap",
                        "source_reference": f"BEN-97110-{prefix}",
                    },
                )
            elif pa_mode == "denied":
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category=f"Specialty Services (CPT {cpt_str})",
                    defaults={
                        "covered": False,
                        "copay_aed": Decimal("0.00"),
                        "coinsurance_pct": Decimal("0.00"),
                        "note": "Excluded benefit under policy schedule without step-therapy authorization",
                        "source_reference": f"BEN-{cpt_str}-{prefix}",
                    },
                )
            else:
                EligibilityBenefit.objects.update_or_create(
                    tenant=tenant,
                    eligibility_check=el_check,
                    category=f"{cpt_obj.group_name or 'Medical Care'} (CPT {cpt_str})",
                    defaults={
                        "covered": True,
                        "copay_aed": Decimal("50.00"),
                        "coinsurance_pct": Decimal("0.00"),
                        "limit_aed": Decimal("10000.00"),
                        "remaining_aed": Decimal("8500.00"),
                        "note": "Standard in-network benefit covered under Gold plan",
                        "source_reference": f"BEN-{cpt_str}-{prefix}",
                    },
                )

            # CDI query for S07
            if recon_mode == "cdi_block":
                DocumentationQuery.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    note=note,
                    defaults={
                        "raised_by": reviewer_user,
                        "raised_at": now - timedelta(hours=2),
                        "reason": QueryReason.UNSUPPORTED_LEVEL,
                        "question": "Please document diabetes complications and peripheral neuropathy severity.",
                        "status": QueryStatus.OPEN,
                    },
                )
                case.billing_status = BillingStatus.CODING
                case.save()

            # Claim Submission
            if recon_mode != "no_era":
                sub, _ = ClaimSubmission.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    claim_id=case_ref,
                    defaults={
                        "payer": payer_obj,
                        "gross_aed": Decimal(billed_str),
                        "net_aed": Decimal(billed_str),
                        "status": ClaimSubmissionStatus.ACKNOWLEDGED if recon_mode not in ("pending_era", "resubmitted") else ClaimSubmissionStatus.SUBMITTED,
                        "scrub_flags": 0,
                        "submitted_at": now - timedelta(hours=2),
                        "acknowledged_at": now - timedelta(hours=1, minutes=30),
                    },
                )

                if recon_mode == "scrub_corrected":
                    ScrubFinding.objects.get_or_create(
                        tenant=tenant,
                        claim_submission=sub,
                        brvr_rule_id="ECL-VR-014",
                        defaults={
                            "object": "Activity",
                            "element": "Modifier",
                            "message": "Laterality modifier recommended for bilateral site.",
                            "severity": ScrubSeverity.WARNING,
                        },
                    )

                if recon_mode == "resubmitted":
                    Resubmission.objects.get_or_create(
                        tenant=tenant,
                        case=case,
                        claim_submission=sub,
                        defaults={
                            "status": ResubmissionStatus.SUBMITTED,
                            "corrected_decision": PreAuthDecision.APPROVE,
                            "resubmission_type": ResubmissionType.CORRECTION,
                            "comment": "Resubmitted with corrected provider identifier.",
                        },
                    )

                # ERA Ingestion & Reconciliation
                if recon_mode not in ("pending_era", "cdi_block"):
                    # Build ERA Lines
                    era_lines = []
                    if recon_mode == "unmatch_extra":
                        era_lines = [
                            {"activity_id": "1", "net_aed": billed_str, "payment_amount_aed": paid_str},
                            {"activity_id": "99", "net_aed": "120.00", "payment_amount_aed": "120.00", "cpt_code": "85025"},
                        ]
                    elif recon_mode == "unmatch_missing":
                        # Billed 2 lines, ERA only has line 1
                        ServiceLine.objects.get_or_create(
                            tenant=tenant,
                            case=case,
                            activity_id="2",
                            defaults={
                                "code": DictCpt.objects.get(code="70551"),
                                "description": "MRI Brain",
                                "net_aed": Decimal("1130.00"),
                                "requested_amount_aed": Decimal("1130.00"),
                                "clinician_id": "DR-FAROOQ-01",
                                "doc_ready": True,
                            },
                        )
                        era_lines = [{"activity_id": "1", "net_aed": billed_str, "payment_amount_aed": paid_str}]
                    elif recon_mode == "mixed_multiline":
                        sl1.net_aed = Decimal("1000.00")
                        sl1.requested_amount_aed = Decimal("1000.00")
                        sl1.save()
                        ServiceLine.objects.get_or_create(
                            tenant=tenant,
                            case=case,
                            activity_id="2",
                            defaults={
                                "code": DictCpt.objects.get(code="70551"),
                                "description": "MRI Brain without contrast",
                                "net_aed": Decimal("800.00"),
                                "requested_amount_aed": Decimal("800.00"),
                                "clinician_id": "DR-FAROOQ-01",
                                "doc_ready": True,
                            },
                        )
                        ServiceLine.objects.get_or_create(
                            tenant=tenant,
                            case=case,
                            activity_id="3",
                            defaults={
                                "code": DictCpt.objects.get(code="80053"),
                                "description": "Comprehensive Metabolic Panel",
                                "net_aed": Decimal("450.00"),
                                "requested_amount_aed": Decimal("450.00"),
                                "clinician_id": "DR-FAROOQ-01",
                                "doc_ready": True,
                            },
                        )
                        era_lines = [
                            {"activity_id": "1", "net_aed": "1000.00", "payment_amount_aed": "1000.00"},
                            {"activity_id": "2", "net_aed": "800.00", "payment_amount_aed": "500.00", "denial_code": "AUTH-001"},
                            {"activity_id": "3", "net_aed": "450.00", "payment_amount_aed": "250.00", "denial_code": "CO-45", "adjustment_reason": "contractual_obligation"},
                        ]
                    else:
                        row_dict = {"activity_id": "1", "net_aed": billed_str, "payment_amount_aed": paid_str}
                        if denial_code_str:
                            row_dict["denial_code"] = denial_code_str
                        if recon_mode == "write_off":
                            row_dict["adjustment_reason"] = "contractual_obligation"
                        era_lines = [row_dict]

                    remittance = ingest_remittance(
                        {
                            "claim_ref": sub.claim_id,
                            "payment_reference": f"ERA-{case_ref}",
                            "lines": era_lines,
                            "date_settlement": today - timedelta(days=2),
                        },
                        tenant=tenant,
                    )
                    recon_res = run_reconciliation(remittance, actor=reviewer_user)

                    # Post Payment if posted
                    if recon_mode == "posted":
                        recon_obj = Reconciliation.objects.filter(remittance=remittance).first()
                        if recon_obj:
                            recon_obj.posted_at = now - timedelta(hours=1)
                            recon_obj.status = ReconStatus.MATCHED
                            recon_obj.save()
                            case.payment_status = PaymentStatus.PAID
                            case.save()

                    # Create Variances and Appeals
                    if "underpaid" in recon_mode:
                        recon_obj = Reconciliation.objects.filter(remittance=remittance).first()
                        if recon_obj:
                            var_status = (
                                VarianceStatus.RECOVERED
                                if recon_mode == "underpaid"
                                else (
                                    VarianceStatus.WRITTEN_OFF
                                    if recon_mode == "underpaid_lost"
                                    else VarianceStatus.INVESTIGATING
                                )
                            )
                            var_obj = Variance.objects.filter(tenant=tenant, reconciliation=recon_obj).first()
                            if not var_obj:
                                var_obj = Variance.objects.create(
                                    tenant=tenant,
                                    reconciliation=recon_obj,
                                    amount_aed=Decimal(billed_str) - Decimal(paid_str),
                                    denial_code_id=denial_code_str,
                                    reason_code=VarianceReasonCode.GENUINE_UNDERPAYMENT,
                                    reason="Payer underpayment with CARC code - appealing based on authorized treatment plan",
                                    status=var_status,
                                    owner=reviewer_user,
                                    routed_to_appeal=True,
                                )
                            else:
                                var_obj.status = var_status
                                var_obj.amount_aed = Decimal(billed_str) - Decimal(paid_str)
                                var_obj.denial_code_id = denial_code_str
                                var_obj.reason_code = VarianceReasonCode.GENUINE_UNDERPAYMENT
                                var_obj.routed_to_appeal = True
                                var_obj.save()

                            app_status = (
                                AppealStatus.WON
                                if recon_mode == "underpaid"
                                else (
                                    AppealStatus.LOST
                                    if recon_mode == "underpaid_lost"
                                    else AppealStatus.SUBMITTED
                                )
                            )
                            make_appeal_package(
                                case_obj=case,
                                claim_id_str=case_ref,
                                payer_obj=payer_obj,
                                denial_code_str=denial_code_str,
                                amount_val=Decimal(billed_str) - Decimal(paid_str),
                                appeal_status=app_status,
                                scenario_name=scenario_desc,
                            )

                    if recon_mode == "short_paid":
                        recon_obj = Reconciliation.objects.filter(remittance=remittance).first()
                        if recon_obj:
                            var_obj = Variance.objects.filter(tenant=tenant, reconciliation=recon_obj).first()
                            if not var_obj:
                                Variance.objects.create(
                                    tenant=tenant,
                                    reconciliation=recon_obj,
                                    amount_aed=Decimal(billed_str) - Decimal(paid_str),
                                    reason_code=VarianceReasonCode.PAYER_ERROR,
                                    reason="Short-paid remittance without CARC code. Payer tariff discrepancy suspected.",
                                    status=VarianceStatus.INVESTIGATING,
                                    owner=reviewer_user,
                                )
                            else:
                                var_obj.amount_aed = Decimal(billed_str) - Decimal(paid_str)
                                var_obj.reason_code = VarianceReasonCode.PAYER_ERROR
                                var_obj.status = VarianceStatus.INVESTIGATING
                                var_obj.save()

                    if recon_mode == "write_off":
                        recon_obj = Reconciliation.objects.filter(remittance=remittance).first()
                        if recon_obj:
                            var_obj = Variance.objects.filter(tenant=tenant, reconciliation=recon_obj).first()
                            if not var_obj:
                                Variance.objects.create(
                                    tenant=tenant,
                                    reconciliation=recon_obj,
                                    amount_aed=Decimal(billed_str) - Decimal(paid_str),
                                    denial_code_id="CO-45",
                                    reason_code=VarianceReasonCode.CONTRACTUAL_WRITE_OFF,
                                    reason="Contractual fee schedule adjustment (CO-45) accepted.",
                                    status=VarianceStatus.WRITTEN_OFF,
                                    owner=reviewer_user,
                                    routed_to_appeal=False,
                                )
                            else:
                                var_obj.amount_aed = Decimal(billed_str) - Decimal(paid_str)
                                var_obj.denial_code_id = "CO-45"
                                var_obj.reason_code = VarianceReasonCode.CONTRACTUAL_WRITE_OFF
                                var_obj.status = VarianceStatus.WRITTEN_OFF
                                var_obj.save()

            # Inpatient Stays
            if "INPATIENT" in case_suffix:
                stay, _ = Stay.objects.get_or_create(
                    tenant=tenant,
                    patient=patient,
                    defaults={
                        "coverage": coverage,
                        "payer": payer_obj.payer_code,
                        "admission_type": AdmissionType.ELECTIVE if "DRG-22" in case_suffix else AdmissionType.EMERGENCY,
                        "ward_type": WardType.PRIVATE if "DRG-22" in case_suffix else WardType.ICU,
                        "status": StayStatus.SETTLED,
                        "risk_level": RiskLevel.LOW,
                        "readiness_score": 90,
                        "drg_code_id": "0801" if "DRG-22" in case_suffix else "0402",
                        "drg_price_aed": Decimal("28500.00") if "DRG-22" in case_suffix else Decimal("64000.00"),
                        "los_days": 4 if "DRG-22" in case_suffix else 9,
                        "admitted_at": now - timedelta(days=5),
                        "discharged_at": now - timedelta(days=1),
                        "agent_decision": StayDecision.APPROVE,
                        "review_status": ReviewStatus.ACCEPTED,
                        "submission_status": SubmissionStatus.ACKNOWLEDGED,
                        "payer_decision": DecisionStatus.APPROVED,
                    },
                )
                AdmissionInfo.objects.get_or_create(
                    tenant=tenant,
                    stay=stay,
                    defaults={
                        "admission_type": stay.admission_type,
                        "ward_type": stay.ward_type,
                        "admitting_diagnosis": "M17.11" if "DRG-22" in case_suffix else "A41.9",
                        "room_number": "412-A",
                        "expected_los_days": 4 if "DRG-22" in case_suffix else 9,
                        "attending_clinician_id": "DR-FAROOQ-01",
                        "admission_date": now - timedelta(days=5),
                    },
                )
                ConcurrentReview.objects.get_or_create(
                    tenant=tenant,
                    stay=stay,
                    sequence=1,
                    defaults={
                        "due_date": today - timedelta(days=3),
                        "status": ConcurrentReviewStatus.APPROVED,
                        "decision": StayDecision.APPROVE,
                        "payer_decision": DecisionStatus.APPROVED,
                        "days_requested": 2,
                        "days_approved": 2,
                        "continued_stay_justification": "Patient requires continued monitoring and IV treatment.",
                        "reviewer": reviewer_user,
                        "reviewed_at": now - timedelta(days=3),
                    },
                )

            # Recovery FWA
            if recon_mode == "recovery_fwa":
                rcv_case, _ = RecoveryCase.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    defaults={
                        "reason": RecoveryReason.OVERBILLING,
                        "amount_aed": Decimal("12400.00"),
                        "status": RecoveryStatus.RECOVERY_DEMANDED,
                        "fwa_flag": True,
                        "hical_required": True,
                    },
                )
                HicalReport.objects.get_or_create(
                    tenant=tenant,
                    recovery_case=rcv_case,
                    report_ref=f"HICAL-{prefix}-2026-001",
                    defaults={
                        "status": HicalStatus.SUBMITTED,
                        "filed_at": now - timedelta(days=2),
                        "submitted_to": "DHIC",
                    },
                )
                den_case_obj, _ = make_appeal_package(
                    case_obj=case,
                    claim_id_str=case_ref,
                    payer_obj=payer_obj,
                    denial_code_str="PRCE-002",
                    amount_val=Decimal("12400.00"),
                    appeal_status=AppealStatus.SUBMITTED,
                    scenario_name=scenario_desc,
                )
                den_case_obj.fwa_flag = True
                den_case_obj.hical_reference = f"DHIC-SUB-{prefix}-2026-001"
                den_case_obj.hical_filed_at = now - timedelta(days=2)
                den_case_obj.save()

                HicalSubmission.objects.get_or_create(
                    tenant=tenant,
                    denial_case=den_case_obj,
                    submission_reference=f"DHIC-SUB-{prefix}-2026-001",
                    defaults={
                        "submission_content": {
                            "case_ref": case_ref,
                            "clawback_reason": "Post-payment audit clawback pattern",
                            "disputed_amount_aed": 12400.00,
                        },
                        "status": "FILED",
                        "dhic_response": "Under investigation by DHIC Regulatory Division",
                    },
                )

            # Pre-Auth Denied Appeal
            if pa_mode == "denied":
                make_appeal_package(
                    case_obj=case,
                    claim_id_str=case_ref,
                    payer_obj=payer_obj,
                    denial_code_str="AUTH-001",
                    amount_val=Decimal(billed_str),
                    appeal_status=AppealStatus.SUBMITTED,
                    scenario_name=scenario_desc,
                )

            # Multiline Mixed Appeal
            if case_suffix == "MULTILINE-MIXED-21":
                make_appeal_package(
                    case_obj=case,
                    claim_id_str=case_ref,
                    payer_obj=payer_obj,
                    denial_code_str="AUTH-001",
                    amount_val=Decimal("300.00"),
                    appeal_status=AppealStatus.SUBMITTED,
                    scenario_name=scenario_desc,
                )

            # Complaint
            if recon_mode == "complaint":
                ComplaintCase.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    defaults={
                        "category": ComplaintCategory.DENIAL_OF_COVERAGE,
                        "status": ComplaintStatus.DETERMINED,
                        "detail": f"Beneficiary disputed co-pay calculation on {case_ref}. Reconciled and resolved.",
                    },
                )

            # AI Shadow Divergence
            if "SHADOW" in case_suffix:
                sc, _ = ShadowComparison.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    defaults={
                        "human_decision": "Deny",
                        "agent_decision": "Approve",
                        "is_divergence": True,
                        "resolved": True,
                        "detected_at": now - timedelta(days=1),
                    },
                )
                Divergence.objects.get_or_create(
                    tenant=tenant,
                    case=case,
                    shadow_comparison=sc,
                    defaults={
                        "agent": "RECONCILIATION",
                        "payer": payer_obj.name,
                        "status": DivergenceStatus.RESOLVED,
                        "detected_at": now - timedelta(days=1),
                    },
                )
                GraduationCell.objects.update_or_create(
                    tenant=tenant,
                    agent_id="RECONCILIATION",
                    payer=payer_obj.name,
                    defaults={"mode": AgentMode.AUTONOMOUS, "accuracy": Decimal("98.50"), "cases": 150},
                )

            # Analytics & Dashboard
            AuditEvent.objects.create(
                tenant=tenant,
                case=case,
                actor=reviewer_user.display_name,
                action=AuditAction.AGENT_DECISION,
                detail=f"Seeded demo audit event for {scenario_desc}",
            )

            status_str = "Pending ERA" if recon_mode == "pending_era" else "CDI Blocked" if recon_mode == "cdi_block" else "Preauth Denied" if pa_mode == "denied" else "Posted" if recon_mode == "posted" else "Matched" if recon_mode in ("matched", "scrub_corrected", "resubmitted") else "Underpaid (Appeal Won)" if recon_mode == "underpaid" else "Underpaid (Appeal Lost)" if recon_mode == "underpaid_lost" else "Underpaid (In Flight)" if recon_mode == "underpaid_open" else "Short-Paid (Payer Error)" if recon_mode == "short_paid" else "Contract Write-Off" if recon_mode == "write_off" else "Recon Exception Open" if "unmatch" in recon_mode else "Mixed Reconciled" if recon_mode == "mixed_multiline" else "Reconciled"
            self.stdout.write(f"  [{i+1:02d}/26] {case_ref:<32} {status_str:<26} -> {scenario_desc}")
            sys.stdout.flush()

        # Dashboard Snapshot
        DashboardSnapshot.objects.update_or_create(
            tenant=tenant,
            metric_key="clean_claims_rate",
            period="today",
            defaults={"value": Decimal("94.20")},
        )
        DashboardSnapshot.objects.update_or_create(
            tenant=tenant,
            metric_key="first_pass_rate",
            period="today",
            defaults={"value": Decimal("88.50")},
        )
        ImpactMetric.objects.update_or_create(
            tenant=tenant,
            period="today",
            defaults={
                "recovered_value_aed": Decimal("245800.00"),
                "denials_prevented": 14,
                "fines_avoided_aed": Decimal("50000.00"),
                "hours_saved": Decimal("120.5"),
            },
        )

        self.stdout.write(self.style.SUCCESS(f"\n[5/8] All 26 RCM Lifecycle Scenarios generated successfully."))

        # ---------------------------------------------------------------------
        # 5. Token Minting
        # ---------------------------------------------------------------------
        jwt_secret = settings.JWT_SIGNING_SECRET
        if jwt_secret:
            token = jwt.encode(
                {
                    "sub": reviewer_user.cognito_sub,
                    "email": reviewer_user.email,
                    "custom:tenant_id": str(tenant.id),
                    "custom:tenant_slug": tenant.slug,
                    "role": "reviewer",
                },
                jwt_secret,
                algorithm="HS256",
            )
            self.stdout.write(self.style.MIGRATE_HEADING("\n[6/8] Bearer Token for Tenant Access (RLS / Auth):"))
            self.stdout.write(token)
            self.stdout.write("Use as: Authorization: Bearer <token above>")
        else:
            self.stdout.write(self.style.WARNING("\n[6/8] JWT_SIGNING_SECRET not set; unauthenticated mode active."))

        self.stdout.write(self.style.SUCCESS(f"\n================================================================================"))
        self.stdout.write(self.style.SUCCESS(f"RCM DEMO SEEDING COMPLETE: 26 Scenarios Active on Tenant '{tenant.slug}'"))
        self.stdout.write(self.style.SUCCESS(f"================================================================================\n"))

    def _wipe_tenant(self, tenant):
        try:
            with connection.cursor() as cursor:
                cursor.execute("ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_delete;")
                cursor.execute("ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;")
                cursor.execute("DELETE FROM audit_event WHERE tenant_id = %s;", [tenant.id])
                cursor.execute("ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_delete;")
                cursor.execute("ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;")
        except Exception:
            pass

        with transaction.atomic():
            Provenance.objects.filter(tenant=tenant).delete()
            DashboardSnapshot.objects.filter(tenant=tenant).delete()
            ImpactMetric.objects.filter(tenant=tenant).delete()
            Notification.objects.filter(tenant=tenant).delete()

            DivergenceResolution.objects.filter(tenant=tenant).delete()
            Divergence.objects.filter(tenant=tenant).delete()
            ShadowComparison.objects.filter(tenant=tenant).delete()
            ModelInvocationLog.objects.filter(tenant=tenant).delete()
            GraduationCell.objects.filter(tenant=tenant).delete()
            LearningEvent.objects.filter(tenant=tenant).delete()
            AgentDecision.objects.filter(tenant=tenant).delete()

            ComplaintCase.objects.filter(tenant=tenant).delete()
            HicalSubmission.objects.filter(tenant=tenant).delete()
            HicalReport.objects.filter(tenant=tenant).delete()
            RecoveryCase.objects.filter(tenant=tenant).delete()
            EvidenceItem.objects.filter(tenant=tenant).delete()
            AppealAssignment.objects.filter(tenant=tenant).delete()
            Appeal.objects.filter(tenant=tenant).delete()
            DenialCase.objects.filter(tenant=tenant).delete()

            ReconException.objects.filter(tenant=tenant).delete()
            Variance.objects.filter(tenant=tenant).delete()
            Reconciliation.objects.filter(tenant=tenant).delete()
            RemitLine.objects.filter(tenant=tenant).delete()
            Remittance.objects.filter(tenant=tenant).delete()

            ScrubFinding.objects.filter(tenant=tenant).delete()
            Resubmission.objects.filter(tenant=tenant).delete()
            EclaimPayload.objects.filter(tenant=tenant).delete()
            ClaimSubmission.objects.filter(tenant=tenant).delete()

            ServiceLine.objects.filter(tenant=tenant).delete()
            Diagnosis.objects.filter(tenant=tenant).delete()
            CaseStatusHistory.objects.filter(tenant=tenant).delete()
            SupportingDoc.objects.filter(tenant=tenant).delete()
            Case.objects.filter(tenant=tenant).delete()

            DocumentationQuery.objects.filter(tenant=tenant).delete()
            ServiceOrder.objects.filter(tenant=tenant).delete()
            NoteSection.objects.filter(tenant=tenant).delete()
            ConsultationNote.objects.filter(tenant=tenant).delete()
            Encounter.objects.filter(tenant=tenant).delete()
            EligibilityCheckItem.objects.filter(tenant=tenant).delete()
            EligibilityCheck.objects.filter(tenant=tenant).delete()
            Visit.objects.filter(tenant=tenant).delete()

            ConcurrentReview.objects.filter(tenant=tenant).delete()
            DischargeSummary.objects.filter(tenant=tenant).delete()
            AdmissionInfo.objects.filter(tenant=tenant).delete()
            StayCoverage.objects.filter(tenant=tenant).delete()
            Stay.objects.filter(tenant=tenant).delete()
            DocumentRequirement.objects.filter(tenant=tenant).delete()
            AuthorizationRequest.objects.filter(tenant=tenant).delete()
            Coverage.objects.filter(tenant=tenant).delete()
            Patient.objects.filter(tenant=tenant).delete()

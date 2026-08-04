"""
Seed concrete ijaza-fe mock data for local Postman + FE demos.
Usage: python manage.py seed_ijaza_mock
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import (
    Emirate,
    Facility,
    Organization,
    OrganizationSettings,
    User,
)
from apps.agents.models import Agent, AgentDecision, AgentRun, TrustGraduation
from apps.claims.models import (
    Claim,
    ClaimLine,
    ClaimMissingInfoItem,
    ClaimStatusHistory,
    Coverage,
    InboxItem,
    Patient,
    Payer,
    PayerPlaybookItem,
    SlaPolicy,
)
from apps.denials.models import Appeal, Denial
from apps.encounters.models import AttestedCode, Encounter, ProposedCode
from apps.eligibility.models import EligibilityCheck

UserModel = get_user_model()


class Command(BaseCommand):
    help = "Insert concrete ijaza-style mock rows (org, patients, claims, denials)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--flush-first",
            action="store_true",
            help="Wipe domain data before seeding.",
        )

    def handle(self, *args, **options):
        if options["flush_first"]:
            from django.core.management import call_command

            call_command("flush_medexa_data", "--yes")

        with transaction.atomic():
            data = seed_all()
        self.stdout.write(self.style.SUCCESS("Ijaza mock data seeded."))
        self.stdout.write(f"  organization_id = {data['organization'].id}")
        self.stdout.write(f"  facility_id     = {data['facility'].id}")
        for p in data["payers"]:
            self.stdout.write(f"  payer {p.code:10} id={p.id}")
        for c in data["claims"]:
            self.stdout.write(f"  claim {c.claim_number} status={c.status} id={c.id}")
        for d in data["denials"]:
            self.stdout.write(f"  denial {d.denial_number} id={d.id}")


def seed_all():
    now = timezone.now()

    org = Organization.objects.create(
        name="AST Medexa Demo Clinic",
        legal_name="AST Middle East DMCC — Medexa Pilot",
        license_number="DXB-CLN-77821",
        trade_license_expiry=date(2027, 12, 31),
        emirate=Emirate.DUBAI,
        market="AE",
        country="AE",
        city="Dubai",
        phone="+97144100000",
        email="ops@medexa.demo",
        website="https://ijaza-fe.vercel.app/",
        is_active=True,
    )
    OrganizationSettings.objects.create(
        organization=org,
        default_agent_mode="shadow",
        auto_approve_threshold=0.96,
        graduation_accuracy_assist=0.88,
        graduation_accuracy_autonomous=0.96,
        email_notifications=True,
        sla_toast_enabled=True,
    )

    facility = Facility.objects.create(
        organization=org,
        name="Jumeirah Outpatient Center",
        code="JUM-OPD",
        emirate=Emirate.DUBAI,
        city="Dubai",
        address="Al Wasl Road, Jumeirah 1",
        phone="+97144100001",
        his_facility_id="HIS-DXB-01",
        is_active=True,
    )

    admin = UserModel.objects.create_user(
        email="admin@medexa.com",
        full_name="Medexa Admin",
        password="admin12345",
        organization=org,
        facility=facility,
        role=User.Role.ADMIN,
        is_staff=True,
        auth_provider=User.AuthProvider.EMAIL,
    )
    reviewer = UserModel.objects.create_user(
        email="demo@medexa.com",
        full_name="Sara Reviewer",
        password="demo12345",
        organization=org,
        facility=facility,
        role=User.Role.REVIEWER,
        auth_provider=User.AuthProvider.EMAIL,
    )
    clinician = UserModel.objects.create_user(
        email="clinician@medexa.com",
        full_name="Dr. Layla Hassan",
        password="clinician123",
        organization=org,
        facility=facility,
        role=User.Role.CLINICIAN,
        auth_provider=User.AuthProvider.EMAIL,
    )

    payers_spec = [
        ("DAMAN", "Daman", 240, 0.82, 0.11),
        ("ENAYA", "ENAYA", 180, 0.76, 0.16),
        ("SUKOON", "Sukoon", 240, 0.79, 0.13),
        ("NEXTCARE", "NEXTCARE", 300, 0.71, 0.19),
        ("NEURON", "Neuron", 240, 0.74, 0.15),
    ]
    payers = {}
    for code, name, sla, appr, den in payers_spec:
        p = Payer.objects.create(
            code=code,
            name=name,
            country="AE",
            default_sla_minutes=sla,
            contact_email=f"providers@{code.lower()}.ae",
            claims_last_7d=42 if code == "DAMAN" else 28,
            approval_rate=appr,
            denial_rate=den,
            inpatient_share=0.18,
            is_active=True,
        )
        payers[code] = p
        PayerPlaybookItem.objects.create(
            payer=p,
            text=f"{name}: require MRI within 6 months for ESI (pre-auth).",
            sort_order=1,
        )
        PayerPlaybookItem.objects.create(
            payer=p,
            text=f"{name}: Emirates ID + member ID must match eligibility response.",
            sort_order=2,
        )
        SlaPolicy.objects.create(
            organization=org,
            payer=p,
            workflow_step="eligibility",
            sla_minutes=sla,
        )

    # Agents
    agents = {}
    for atype, name in [
        (Agent.AgentType.ELIGIBILITY, "Eligibility Agent"),
        (Agent.AgentType.PREAUTH, "Pre-Authorization Agent"),
        (Agent.AgentType.SUBMISSION, "Claim Submission Agent"),
        (Agent.AgentType.RECONCILIATION, "Reconciliation Agent"),
        (Agent.AgentType.DENIAL_APPEAL, "Denial Appeal Agent"),
    ]:
        agents[atype] = Agent.objects.create(
            agent_type=atype,
            name=name,
            version="1.2.0",
            region="me-central-1",
            is_active=True,
            human_agreement_rate=0.91,
            decisions_count=120,
            uptime_percent=99.4,
            latency_ms=420,
        )

    for code, p in payers.items():
        TrustGraduation.objects.create(
            agent=agents[Agent.AgentType.ELIGIBILITY],
            payer=p,
            mode=TrustGraduation.Mode.ASSIST if code == "DAMAN" else TrustGraduation.Mode.SHADOW,
            accuracy_rate=0.93 if code == "DAMAN" else 0.86,
            case_count=80 if code == "DAMAN" else 35,
        )

    # Patients (ijaza-style)
    patients_spec = [
        {
            "mrn": "MRN-220486",
            "first_name": "Fatima",
            "last_name": "Al Mansouri",
            "dob": date(1988, 4, 12),
            "gender": "F",
            "emirates_id": "784-1988-1234567-1",
            "phone": "+971501112233",
            "nationality": "AE",
            "payer": "DAMAN",
            "member_id": "DAM-998877",
        },
        {
            "mrn": "MRN-331902",
            "first_name": "Omar",
            "last_name": "Al Suwaidi",
            "dob": date(1979, 9, 3),
            "gender": "M",
            "emirates_id": "784-1979-4455667-2",
            "phone": "+971504445566",
            "nationality": "AE",
            "payer": "ENAYA",
            "member_id": "ENA-554433",
        },
        {
            "mrn": "MRN-118774",
            "first_name": "Noor",
            "last_name": "Abdullah",
            "dob": date(1995, 1, 22),
            "gender": "F",
            "emirates_id": "784-1995-7788990-3",
            "phone": "+971507778899",
            "nationality": "AE",
            "payer": "SUKOON",
            "member_id": "SUK-112233",
        },
        {
            "mrn": "MRN-552001",
            "first_name": "Hassan",
            "last_name": "Al Kaabi",
            "dob": date(1972, 6, 18),
            "gender": "M",
            "emirates_id": "784-1972-3344556-4",
            "phone": "+971509990011",
            "nationality": "AE",
            "payer": "NEXTCARE",
            "member_id": "NXT-778899",
        },
    ]
    patients = {}
    coverages = {}
    for row in patients_spec:
        pat = Patient.objects.create(
            organization=org,
            facility=facility,
            mrn=row["mrn"],
            first_name=row["first_name"],
            last_name=row["last_name"],
            date_of_birth=row["dob"],
            gender=row["gender"],
            emirates_id=row["emirates_id"],
            phone=row["phone"],
            email=f"{row['first_name'].lower()}.{row['last_name'].split()[0].lower()}@patient.demo",
            nationality=row["nationality"],
            preferred_language="en",
            is_active=True,
        )
        cov = Coverage.objects.create(
            patient=pat,
            payer=payers[row["payer"]],
            member_id=row["member_id"],
            policy_number=f"POL-{row['payer']}-{row['mrn'][-4:]}",
            plan_name=f"{row['payer']} Gold Network",
            network="Gold",
            effective_from=date(2025, 1, 1),
            effective_to=date(2026, 12, 31),
            status=Coverage.Status.ACTIVE,
        )
        patients[row["mrn"]] = pat
        coverages[row["mrn"]] = cov

    claims = []
    denials = []

    # --- CLM-1042 Fatima / Daman (login hero card) ---
    fatima = patients["MRN-220486"]
    enc1042 = Encounter.objects.create(
        organization=org,
        facility=facility,
        patient=fatima,
        clinician=clinician,
        care_setting=Encounter.CareSetting.OUTPATIENT,
        encounter_date=now - timedelta(days=2),
        started_at=now - timedelta(days=2, hours=1),
        ended_at=now - timedelta(days=2),
        status=Encounter.Status.CLAIM_GENERATED,
        transcript=(
            "Physician: What brings you in today?\n"
            "Patient: Left shoulder pain for three months, worse at night.\n"
            "Physician: Limited abduction; we'll start PT and confirm imaging."
        ),
        soap_note="Shoulder pain; PT exercises; ICD M25.512; CPT 97110.",
        chief_complaint="Left shoulder pain",
        preauth_ref="PA-2026-1042",
        nphies_status="not_applicable",
    )
    pc_icd = ProposedCode.objects.create(
        encounter=enc1042,
        code_system=ProposedCode.CodeSystem.ICD10,
        code="M25.512",
        description="Pain in left shoulder",
        evidence_text="Left shoulder pain for three months",
        start_time="00:01:12",
        end_time="00:01:28",
        confidence=0.92,
        proposed_by="system",
        status=ProposedCode.Status.CONFIRMED,
    )
    pc_cpt = ProposedCode.objects.create(
        encounter=enc1042,
        code_system=ProposedCode.CodeSystem.CPT,
        code="97110",
        description="Therapeutic exercises",
        evidence_text="start PT",
        start_time="00:04:00",
        end_time="00:08:30",
        confidence=0.88,
        proposed_by="system",
        status=ProposedCode.Status.CONFIRMED,
    )
    at_icd = AttestedCode.objects.create(
        encounter=enc1042,
        proposed_code=pc_icd,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.ICD10,
        code="M25.512",
        description="Pain in left shoulder",
        status=AttestedCode.Status.ACCEPTED,
    )
    at_cpt = AttestedCode.objects.create(
        encounter=enc1042,
        proposed_code=pc_cpt,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.CPT,
        code="97110",
        description="Therapeutic exercises",
        status=AttestedCode.Status.ACCEPTED,
    )

    claim1042 = Claim.objects.create(
        organization=org,
        facility=facility,
        patient=fatima,
        payer=payers["DAMAN"],
        coverage=coverages["MRN-220486"],
        encounter=enc1042,
        claim_number="CLM-1042",
        claim_type=Claim.ClaimType.OUTPATIENT,
        status=Claim.Status.READY_FOR_PREAUTH,
        agent_stage="preauth",
        pipeline_stage=Claim.PipelineStage.AI_AGENT,
        journey_percent=35,
        service_date=(now - timedelta(days=2)).date(),
        procedure_summary="Therapeutic exercises — left shoulder",
        sla_due_at=now + timedelta(hours=3),
        assigned_to=reviewer,
        agent_recommendation="eligible",
        recommendation_score=0.90,
        governing_rule_code="ELIG-DAMAN-001",
        data_completeness_score=78,
        payment_likelihood=0.87,
        denial_likelihood=0.09,
        avg_payer_response_minutes=210,
        risk_flags=["docs_pending_mri"],
        improvement_levers=[
            {"label": "Upload MRI report", "points": 9},
            {"label": "Confirm network auth", "points": 4},
        ],
        total_amount=Decimal("450.00"),
        currency="AED",
        created_by=clinician,
    )
    ClaimLine.objects.create(
        claim=claim1042,
        line_number=1,
        cpt_code="97110",
        modifier="",
        icd10_code="M25.512",
        icd_codes=["M25.512"],
        description="Therapeutic exercises",
        units=Decimal("3.00"),
        unit_price=Decimal("150.00"),
        billed_amount=Decimal("450.00"),
        paid_amount=Decimal("0.00"),
        variance=Decimal("450.00"),
        line_status=ClaimLine.LineStatus.OPEN,
        attested_code=at_cpt,
    )
    ClaimMissingInfoItem.objects.create(
        claim=claim1042,
        label="MRI report within 6 months",
        status=ClaimMissingInfoItem.Status.OPEN,
        points_if_resolved=9,
    )
    for fr, to, stage in [
        ("", Claim.Status.READY_FOR_ELIGIBILITY, "ai_agent"),
        (
            Claim.Status.READY_FOR_ELIGIBILITY,
            Claim.Status.ELIGIBILITY_PENDING,
            "ai_agent",
        ),
        (
            Claim.Status.ELIGIBILITY_PENDING,
            Claim.Status.READY_FOR_PREAUTH,
            "ai_agent",
        ),
    ]:
        ClaimStatusHistory.objects.create(
            claim=claim1042,
            from_status=fr,
            to_status=to,
            from_stage="",
            to_stage=stage,
            changed_by=None,
            reason="Seeded journey",
            source="seed",
        )
    run = AgentRun.objects.create(
        claim=claim1042,
        agent=agents[Agent.AgentType.ELIGIBILITY],
        mode=AgentRun.Mode.ASSIST,
        status=AgentRun.Status.COMPLETED,
        started_at=now - timedelta(hours=2),
        completed_at=now - timedelta(hours=2) + timedelta(minutes=1),
    )
    AgentDecision.objects.create(
        agent_run=run,
        decision=AgentDecision.Decision.ELIGIBLE,
        confidence_score=0.90,
        reasoning_text="Active Daman coverage; member ID matched.",
        missing_info=["mri_within_6_months"],
        recommended_action="Proceed to pre-auth; request MRI.",
        risk_flags=["docs_pending_mri"],
        approval_likelihood=0.87,
        governing_rule_code="ELIG-DAMAN-001",
    )
    EligibilityCheck.objects.create(
        claim=claim1042,
        coverage=coverages["MRN-220486"],
        agent_run=run,
        result=EligibilityCheck.Result.ELIGIBLE,
        confidence_score=0.90,
        missing_information=["mri_within_6_months"],
        explanation="Coverage active on service date.",
    )
    InboxItem.objects.create(
        organization=org,
        item_type=InboxItem.ItemType.CLAIM,
        title="Fatima Al Mansouri · CLM-1042",
        subtitle="Pre-auth · Daman · MRI missing",
        claim=claim1042,
        payer=payers["DAMAN"],
        agent_recommendation="eligible",
        priority=InboxItem.Priority.URGENT,
        status=InboxItem.Status.OPEN,
        sla_due_at=claim1042.sla_due_at,
        assigned_to=reviewer,
        tab_key="urgent_sla",
    )
    claims.append(claim1042)

    # --- CLM-1014 Omar / ENAYA — pending human review (ESI denial pattern risk) ---
    omar = patients["MRN-331902"]
    enc1014 = Encounter.objects.create(
        organization=org,
        facility=facility,
        patient=omar,
        clinician=clinician,
        care_setting=Encounter.CareSetting.OUTPATIENT,
        encounter_date=now - timedelta(days=5),
        started_at=now - timedelta(days=5, hours=1),
        ended_at=now - timedelta(days=5),
        status=Encounter.Status.CLAIM_GENERATED,
        transcript="Lumbar pain; considering ESI 62311 after failed physio.",
        soap_note="Chronic LBP; ESI candidate.",
        chief_complaint="Low back pain",
    )
    at_cpt2 = AttestedCode.objects.create(
        encounter=enc1014,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.CPT,
        code="62311",
        description="Epidural injection lumbar",
        status=AttestedCode.Status.ACCEPTED,
    )
    AttestedCode.objects.create(
        encounter=enc1014,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.ICD10,
        code="M54.5",
        description="Low back pain",
        status=AttestedCode.Status.ACCEPTED,
    )
    claim1014 = Claim.objects.create(
        organization=org,
        facility=facility,
        patient=omar,
        payer=payers["ENAYA"],
        coverage=coverages["MRN-331902"],
        encounter=enc1014,
        claim_number="CLM-1014",
        claim_type=Claim.ClaimType.OUTPATIENT,
        status=Claim.Status.PENDING_HUMAN_REVIEW,
        agent_stage="human_review",
        pipeline_stage=Claim.PipelineStage.HUMAN_REVIEW,
        journey_percent=50,
        service_date=(now - timedelta(days=5)).date(),
        procedure_summary="Lumbar ESI 62311",
        sla_due_at=now + timedelta(hours=1),
        assigned_to=reviewer,
        agent_recommendation="pre_auth_required",
        recommendation_score=0.84,
        governing_rule_code="PA-PAIN-ESI-001",
        data_completeness_score=44,
        payment_likelihood=0.61,
        denial_likelihood=0.28,
        risk_flags=["mri_missing", "conservative_therapy_undocumented"],
        improvement_levers=[
            {"label": "Attach MRI < 6 months", "points": 12},
            {"label": "Document 6 weeks physio", "points": 10},
        ],
        total_amount=Decimal("3200.00"),
        currency="AED",
        created_by=clinician,
    )
    ClaimLine.objects.create(
        claim=claim1014,
        line_number=1,
        cpt_code="62311",
        icd10_code="M54.5",
        icd_codes=["M54.5"],
        description="Epidural injection lumbar",
        units=Decimal("1.00"),
        unit_price=Decimal("3200.00"),
        billed_amount=Decimal("3200.00"),
        variance=Decimal("3200.00"),
        line_status=ClaimLine.LineStatus.OPEN,
        attested_code=at_cpt2,
    )
    ClaimMissingInfoItem.objects.create(
        claim=claim1014,
        label="MRI within 6 months",
        status=ClaimMissingInfoItem.Status.OPEN,
        points_if_resolved=12,
    )
    ClaimMissingInfoItem.objects.create(
        claim=claim1014,
        label="Conservative therapy 6 weeks",
        status=ClaimMissingInfoItem.Status.REQUESTED,
        points_if_resolved=10,
    )
    InboxItem.objects.create(
        organization=org,
        item_type=InboxItem.ItemType.CLAIM,
        title="Omar Al Suwaidi · CLM-1014",
        subtitle="ENAYA · ESI pre-auth · missing MRI",
        claim=claim1014,
        payer=payers["ENAYA"],
        agent_recommendation="pre_auth_required",
        priority=InboxItem.Priority.CRITICAL,
        sla_due_at=claim1014.sla_due_at,
        assigned_to=reviewer,
        tab_key="op_auth",
    )
    claims.append(claim1014)

    # --- CLM-1017 Noor / Sukoon — submitted then denied → appeal pattern ---
    noor = patients["MRN-118774"]
    enc1017 = Encounter.objects.create(
        organization=org,
        facility=facility,
        patient=noor,
        clinician=clinician,
        care_setting=Encounter.CareSetting.OUTPATIENT,
        encounter_date=now - timedelta(days=20),
        started_at=now - timedelta(days=20, hours=1),
        ended_at=now - timedelta(days=20),
        status=Encounter.Status.CLAIM_GENERATED,
        transcript="Knee OA follow-up; viscosupplementation discussed.",
        soap_note="Knee OA; injection.",
        chief_complaint="Right knee pain",
    )
    at_cpt3 = AttestedCode.objects.create(
        encounter=enc1017,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.CPT,
        code="20610",
        description="Arthrocentesis major joint",
        status=AttestedCode.Status.ACCEPTED,
    )
    claim1017 = Claim.objects.create(
        organization=org,
        facility=facility,
        patient=noor,
        payer=payers["SUKOON"],
        coverage=coverages["MRN-118774"],
        encounter=enc1017,
        claim_number="CLM-1017",
        claim_type=Claim.ClaimType.OUTPATIENT,
        status=Claim.Status.APPEAL_SUBMITTED,
        agent_stage="denial_appeal",
        pipeline_stage=Claim.PipelineStage.PAYER,
        journey_percent=90,
        service_date=(now - timedelta(days=20)).date(),
        procedure_summary="Knee arthrocentesis 20610",
        sla_due_at=now + timedelta(days=2),
        assigned_to=reviewer,
        agent_recommendation="deny",
        recommendation_score=0.55,
        governing_rule_code="DENY-SUK-MEDNEC-014",
        data_completeness_score=70,
        payment_likelihood=0.42,
        denial_likelihood=0.58,
        risk_flags=["medical_necessity", "frequency_limit"],
        total_amount=Decimal("1800.00"),
        currency="AED",
        created_by=clinician,
    )
    ClaimLine.objects.create(
        claim=claim1017,
        line_number=1,
        cpt_code="20610",
        icd10_code="M17.11",
        icd_codes=["M17.11"],
        description="Arthrocentesis major joint",
        units=Decimal("1.00"),
        unit_price=Decimal("1800.00"),
        billed_amount=Decimal("1800.00"),
        paid_amount=Decimal("0.00"),
        variance=Decimal("1800.00"),
        line_status=ClaimLine.LineStatus.UNMATCHED,
        denial_code="CO-50",
        attested_code=at_cpt3,
    )
    denial = Denial.objects.create(
        organization=org,
        claim=claim1017,
        payer=payers["SUKOON"],
        denial_number="APL-1017",
        denial_code="CO-50",
        denial_reason="Medical necessity not established for repeat joint injection.",
        amount=Decimal("1800.00"),
        currency="AED",
        status=Denial.Status.IN_APPEAL,
        urgency_score=0.72,
        value_score=0.55,
        winnability_score=0.64,
        priority_score=0.50 * 0.72 + 0.30 * 0.55 + 0.20 * 0.64,
        dhic_deadline_at=now + timedelta(days=12),
        assigned_to=reviewer,
    )
    Appeal.objects.create(
        denial=denial,
        appeal_number="APL-1017-A1",
        status=Appeal.Status.SUBMITTED,
        draft_letter=(
            "Member has documented OA with failed oral therapy; "
            "request overturn of CO-50 based on clinical notes dated service."
        ),
        submitted_at=now - timedelta(days=1),
    )
    InboxItem.objects.create(
        organization=org,
        item_type=InboxItem.ItemType.DENIAL,
        title="Noor Abdullah · APL-1017",
        subtitle="Sukoon · CO-50 · AED 1,800",
        claim=claim1017,
        denial=denial,
        payer=payers["SUKOON"],
        agent_recommendation="appeal",
        priority=InboxItem.Priority.URGENT,
        sla_due_at=denial.dhic_deadline_at,
        assigned_to=reviewer,
        tab_key="denials",
    )
    claims.append(claim1017)
    denials.append(denial)

    # --- CLM-1099 Hassan / NEXTCARE — reconciled underpaid pattern ---
    hassan = patients["MRN-552001"]
    enc1099 = Encounter.objects.create(
        organization=org,
        facility=facility,
        patient=hassan,
        clinician=clinician,
        care_setting=Encounter.CareSetting.OUTPATIENT,
        encounter_date=now - timedelta(days=40),
        started_at=now - timedelta(days=40, hours=1),
        ended_at=now - timedelta(days=40),
        status=Encounter.Status.CLAIM_GENERATED,
        transcript="Diabetes follow-up; labs reviewed.",
        soap_note="T2DM follow-up.",
        chief_complaint="Diabetes review",
    )
    at_cpt4 = AttestedCode.objects.create(
        encounter=enc1099,
        clinician=clinician,
        code_system=ProposedCode.CodeSystem.CPT,
        code="99214",
        description="Office visit established moderate",
        status=AttestedCode.Status.ACCEPTED,
    )
    claim1099 = Claim.objects.create(
        organization=org,
        facility=facility,
        patient=hassan,
        payer=payers["NEXTCARE"],
        coverage=coverages["MRN-552001"],
        encounter=enc1099,
        claim_number="CLM-1099",
        claim_type=Claim.ClaimType.OUTPATIENT,
        status=Claim.Status.UNDERPAID,
        agent_stage="reconciliation",
        pipeline_stage=Claim.PipelineStage.PAYER,
        journey_percent=88,
        service_date=(now - timedelta(days=40)).date(),
        procedure_summary="Office visit 99214",
        sla_due_at=now + timedelta(days=5),
        assigned_to=reviewer,
        agent_recommendation="underpaid",
        recommendation_score=0.80,
        data_completeness_score=95,
        payment_likelihood=0.95,
        denial_likelihood=0.05,
        total_amount=Decimal("520.00"),
        currency="AED",
        created_by=clinician,
    )
    ClaimLine.objects.create(
        claim=claim1099,
        line_number=1,
        cpt_code="99214",
        icd10_code="E11.9",
        icd_codes=["E11.9"],
        description="Office visit established moderate",
        units=Decimal("1.00"),
        unit_price=Decimal("520.00"),
        billed_amount=Decimal("520.00"),
        paid_amount=Decimal("390.00"),
        variance=Decimal("130.00"),
        line_status=ClaimLine.LineStatus.UNDERPAID,
        denial_code="CO-45",
        attested_code=at_cpt4,
    )
    claims.append(claim1099)

    return {
        "organization": org,
        "facility": facility,
        "payers": list(payers.values()),
        "claims": claims,
        "denials": denials,
        "users": [admin, reviewer, clinician],
    }

"""
Shared fixture builders for Group H (apps/claim_submission) tests. Not a
test module itself — Django's test runner ignores files not named `test_*`.

Kept self-contained inside apps/claim_submission/tests/ rather than
importing apps.group_d.tests._fixtures — each group's test support stays
its own group's concern, mirroring the "all Group D tests stay in Group D"
convention in the other direction (Group H tests don't reach into Group D).
"""
from __future__ import annotations

from decimal import Decimal

from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Case, Coverage, DictCpt, DictIcd10cm, Diagnosis, Patient, Payer, ServiceLine
from apps.common.enums import (
    AgentDecisionValue,
    CaseStatus,
    DiagnosisType,
    EligibilityOutcome,
    QueryReason,
    RiskLevel,
    VisitType,
)
from apps.encounters.models import ConsultationNote, DocumentationQuery, Encounter, Visit


def make_tenant(slug: str, *, facility_license: str = "DHA-F-0009999") -> Tenant:
    # `facility_license` (LLD §4.3.1 p.78) feeds Header.SenderID/Claim.ProviderID/
    # Encounter.FacilityID in the WP-73 XML — required (non-blank) there, so
    # every Group H test tenant needs one, not just the XML-specific tests.
    return Tenant.objects.create(
        name=f"Claim Submission {slug} Tenant", slug=slug, facility_license=facility_license
    )


def make_reviewer(tenant: Tenant, email: str) -> AppUser:
    return AppUser.objects.create_user(
        email=email, display_name="Claim Submission Reviewer", tenant=tenant, cognito_sub=f"sub-{email}"
    )


def make_payer(payer_code: str, name: str) -> Payer:
    payer, _ = Payer.objects.get_or_create(payer_code=payer_code, defaults={"name": name})
    return payer


def make_patient(tenant: Tenant, *, mrn: str, emirates_id: str, full_name: str) -> Patient:
    patient = Patient(tenant=tenant, mrn=mrn)
    patient.set_emirates_id(emirates_id)
    patient.set_full_name(full_name)
    patient.save()
    return patient


def make_approved_case(
    tenant: Tenant,
    patient: Patient,
    payer: Payer,
    reviewer: AppUser,
    *,
    case_ref: str,
    status: str = CaseStatus.APPROVED,
    doc_ready: bool = True,
    auth_required: bool = False,
    prior_authorization_id: str | None = None,
    with_diagnosis: bool = True,
    with_service_line: bool = True,
    clinician_id: str = "DR-CS-1",
) -> Case:
    """Case + Coverage + Encounter/Visit/ConsultationNote, optionally with one
    Diagnosis and one billable ServiceLine — the WP-71 trigger precondition
    is `status=Approved` ("reviewer approves the case", LLD §6.4 p.87)."""
    visit = Visit.objects.create(
        tenant=tenant,
        patient=patient,
        facility_id="FAC-CS-1",
        department="OPD",
        visit_type=VisitType.WALK_IN,
        checked_in_at=timezone.now(),
        checked_in_by=reviewer,
        eligibility_state=EligibilityOutcome.ELIGIBLE,
    )
    encounter = Encounter.objects.create(
        tenant=tenant,
        patient=patient,
        facility_id="FAC-CS-1",
        clinician_id="DR-CS-1",
        encounter_type="Outpatient",
        start_at=timezone.now(),
    )
    note = ConsultationNote.objects.create(tenant=tenant, visit=visit, encounter=encounter)

    coverage = Coverage(tenant=tenant, patient=patient, payer=payer)
    coverage.set_member_id(f"MEMBER-{case_ref}")
    coverage.save()

    case = Case.objects.create(
        tenant=tenant,
        case_ref=case_ref,
        patient=patient,
        coverage=coverage,
        encounter=encounter,
        visit=visit,
        consultation_note=note,
        payer=payer,
        service_summary="OPD consultation",
        risk_level=RiskLevel.LOW,
        readiness_score=90,
        agent_decision=AgentDecisionValue.APPROVE,
        agent_explanation="ok",
        sla_minutes_remaining=100,
        status=status,
    )
    encounter.case = case
    encounter.save()
    note.case = case
    note.save()

    if with_diagnosis:
        icd_code, _ = DictIcd10cm.objects.get_or_create(
            code=f"J02.9-{case_ref}", defaults={"description": "Acute pharyngitis, unspecified"}
        )
        Diagnosis.objects.create(
            tenant=tenant,
            case=case,
            encounter=encounter,
            code=icd_code,
            description="Acute pharyngitis, unspecified",
            type=DiagnosisType.PRINCIPAL,
            is_primary=True,
            ordinal=1,
        )

    if with_service_line:
        cpt_code, _ = DictCpt.objects.get_or_create(
            code=f"99213-{case_ref}", defaults={"description": "Office visit, established patient"}
        )
        ServiceLine.objects.create(
            tenant=tenant,
            case=case,
            code=cpt_code,
            description="Office visit, established patient",
            quantity=Decimal("1.00"),
            net_aed=Decimal("150.00"),
            clinician_id=clinician_id,
            requested_amount_aed=Decimal("150.00"),
            approved_amount_aed=Decimal("150.00"),
            doc_ready=doc_ready,
            auth_required=auth_required,
            prior_authorization_id=prior_authorization_id,
        )

    return case


def make_open_documentation_query(case: Case, raised_by: AppUser) -> DocumentationQuery:
    """A `QUERY_OPEN` blocker (API Spec §5.7) — distinct from `doc_ready`."""
    return DocumentationQuery.objects.create(
        tenant=case.tenant,
        case=case,
        note=case.consultation_note,
        reason=QueryReason.MISSING_MDM,
        question="Please clarify the level of medical decision making documented.",
        raised_by=raised_by,
        raised_at=timezone.now(),
    )

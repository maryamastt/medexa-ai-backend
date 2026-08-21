"""
Shared fixture builders for Group D (WP-37+) round-trip tests. Not a test
module itself — Django's test runner ignores files not named `test_*`.

Kept inside apps/group_d/tests/ per team convention: every Group D test
artifact (including shared helpers) stays inside this app, nothing leaks
into apps/claims, apps/encounters, or a root-level tests/ folder.
"""
from __future__ import annotations

from django.utils import timezone

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Case, Coverage, Patient, Payer
from apps.common.enums import AgentDecisionValue, RiskLevel, VisitType
from apps.encounters.models import ConsultationNote, Encounter, Visit


def make_tenant(slug: str) -> Tenant:
    return Tenant.objects.create(name=f"Group D {slug} Tenant", slug=slug)


def make_reviewer(tenant: Tenant, email: str) -> AppUser:
    return AppUser.objects.create_user(
        email=email, display_name="Group D Reviewer", tenant=tenant, cognito_sub=f"sub-{email}"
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


def make_case_with_encounter(
    tenant: Tenant,
    patient: Patient,
    payer: Payer,
    reviewer: AppUser,
    *,
    case_ref: str,
) -> tuple[Case, Encounter, Visit, ConsultationNote]:
    """One Case + its Visit/Encounter/ConsultationNote/Coverage, all linked."""
    visit = Visit.objects.create(
        tenant=tenant,
        patient=patient,
        facility_id="FAC-GD-1",
        department="OPD",
        visit_type=VisitType.WALK_IN,
        checked_in_at=timezone.now(),
        checked_in_by=reviewer,
    )
    encounter = Encounter.objects.create(
        tenant=tenant,
        patient=patient,
        facility_id="FAC-GD-1",
        clinician_id="DR-GD-1",
        encounter_type="Outpatient",
        start_at=timezone.now(),
    )
    encounter.set_presenting_complaint("Sore throat and mild fever")
    encounter.save()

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
    )

    encounter.case = case
    encounter.save()
    note.case = case
    note.save()

    return case, encounter, visit, note

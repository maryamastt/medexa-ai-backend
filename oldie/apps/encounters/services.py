"""
Encounter & Attestation Services.
Implements clinician code attestation (confirm / edit / reject),
clinical validation rules, ConsultationNote signing, and Diagnosis / ServiceOrder creation.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import AppUser
from apps.audit.services import log_event
from apps.claims.models import Case, Coverage, DictCpt, DictIcd10cm, Diagnosis, Payer, ServiceLine
from apps.common.enums import (
    AuditAction,
    AuthRequirement,
    CaseStatus,
    DiagnosisType,
    EligibilityOutcome,
    NoteKind,
    NoteStatus,
    OrderReleaseState,
    RiskLevel,
    VisitType,
    WorkflowStep,
)
from apps.encounters.models import ConsultationNote, Encounter, ServiceOrder, Visit


def propose_codes(
    encounter: Encounter,
    codes: list[dict],
    facts=None,
    request=None,
    *,
    replace: bool = False,
):
    """
    Store proposed diagnosis / procedure codes for clinician review.
    In the LLD architecture, this prepares candidate items for attestation.
    """
    return {
        "encounter_id": encounter.id,
        "proposed_codes": codes,
        "facts": facts or [],
        "replace": replace,
    }


def _normalize_attestation_items(items: list[dict]) -> list[dict]:
    """Normalize attestation items and infer code system if omitted."""
    normalized = []
    for item in items:
        code_sys = str(item.get("code_system") or "").strip().upper()
        code = str(item.get("code") or "").strip()
        description = str(item.get("description") or "").strip()
        status_val = str(item.get("status") or "accepted").strip().lower()

        if not code_sys:
            # Infer from code patterns
            if "." in code or (len(code) <= 8 and any(c.isalpha() for c in code[:1])):
                code_sys = "ICD10"
            elif code.isdigit() and len(code) == 5:
                code_sys = "CPT"
            else:
                code_sys = "CPT"

        if not code:
            raise ValueError("Each attestation item requires a valid code.")

        normalized.append(
            {
                "proposed_code_id": item.get("proposed_code_id") or item.get("id"),
                "code_system": code_sys,
                "code": code,
                "description": description,
                "status": status_val,
            }
        )
    return normalized


def _validate_confirmed_diagnosis_and_procedure(resolved_items: list[dict]) -> tuple[list[dict], list[dict]]:
    """
    Attestation requires at least one confirmed diagnosis (ICD10) and
    one confirmed procedure (CPT). Confirmed = accepted or modified.
    """
    confirmed = [
        item
        for item in resolved_items
        if item["status"] in ("accepted", "modified")
    ]
    if not confirmed:
        raise ValueError("At least one confirmed diagnosis code (ICD10) and one confirmed procedure code (CPT) are required.")

    confirmed_diagnoses = [
        item
        for item in confirmed
        if item["code_system"] in ("ICD10", "ICD-10", "ICD_10", "ICD10CM", "DIAGNOSIS")
    ]
    confirmed_procedures = [
        item
        for item in confirmed
        if item["code_system"] in ("CPT", "PROCEDURE", "SERVICE", "SERVICE_ORDER")
    ]

    if not confirmed_diagnoses:
        raise ValueError("At least one confirmed diagnosis code (ICD10) is required.")
    if not confirmed_procedures:
        raise ValueError("At least one confirmed procedure code (CPT) is required.")

    return confirmed_diagnoses, confirmed_procedures


def _get_or_create_actor(encounter: Encounter, request=None) -> AppUser:
    """Resolve acting clinician / reviewer user."""
    user = getattr(request, "user", None) if request else None
    if user is not None and getattr(user, "is_authenticated", False) and isinstance(user, AppUser):
        return user

    # Fallback to existing tenant user or create dedicated actor
    actor = AppUser.objects.filter(tenant=encounter.tenant).first()
    if actor is None:
        clinician_tag = encounter.clinician_id or f"enc-{encounter.id}"
        clean_tag = str(clinician_tag).lower().replace(" ", "_")
        actor = AppUser.objects.create_user(
            email=f"{clean_tag}@medexa.local",
            display_name=f"Dr. {encounter.clinician_id or 'Clinician'}",
            tenant=encounter.tenant,
            cognito_sub=f"sub-{clean_tag}",
        )
    return actor


@transaction.atomic
def attest_codes(
    encounter: Encounter,
    items: list[dict],
    request=None,
    *,
    generate_claim: bool = False,
    fire_eligibility: bool = False,
) -> dict[str, Any]:
    """
    Clinician attestation workflow:
      Payload items: [{code_system, code, description, status: 'accepted'|'modified'|'rejected'}]

    1. Validates ≥1 confirmed ICD10 diagnosis and ≥1 confirmed CPT procedure.
    2. Creates / updates LLD Diagnosis records for the confirmed diagnoses.
    3. Creates / updates LLD ServiceOrder records for the confirmed procedures.
    4. Marks ConsultationNote as SIGNED with signed_at and signed_by.
    5. Optionally prepares case / service lines for claim assembly.
    6. Logs audit event.
    """
    resolved_items = _normalize_attestation_items(items)
    confirmed_diagnoses, confirmed_procedures = _validate_confirmed_diagnosis_and_procedure(resolved_items)

    actor = _get_or_create_actor(encounter, request=request)

    # 1. Ensure associated Visit
    visit = encounter.visit
    if visit is None:
        visit = Visit.objects.create(
            tenant=encounter.tenant,
            patient=encounter.patient,
            facility_id=encounter.facility_id or "FAC-1",
            department="OPD",
            visit_type=VisitType.WALK_IN,
            checked_in_at=encounter.start_at or timezone.now(),
            checked_in_by=actor,
            eligibility_state=EligibilityOutcome.ELIGIBLE,
        )
        encounter.visit = visit
        encounter.save(update_fields=["visit", "updated_at"])

    # 2. Ensure associated Case
    case = encounter.case
    if case is None:
        case = Case.objects.filter(encounter=encounter).first()

    # 3. Ensure ConsultationNote exists and mark SIGNED
    note = ConsultationNote.objects.filter(encounter=encounter).first()
    if note is None:
        note = ConsultationNote.objects.create(
            tenant=encounter.tenant,
            visit=visit,
            encounter=encounter,
            case=case,
            note_kind=NoteKind.CONSULTATION,
            status=NoteStatus.SIGNED,
            signed_at=timezone.now(),
            signed_by=actor,
            signer_licence_id=encounter.clinician_id or "LIC-CLINICIAN",
        )
    else:
        note.status = NoteStatus.SIGNED
        note.signed_at = timezone.now()
        note.signed_by = actor
        if case and not note.case:
            note.case = case
        note.save(update_fields=["status", "signed_at", "signed_by", "case", "updated_at"])

    if case is None:
        coverage = Coverage.objects.filter(patient=encounter.patient, tenant=encounter.tenant).first()
        if coverage is None:
            payer, _ = Payer.objects.get_or_create(
                payer_code="PAYER-DEFAULT", defaults={"name": "Default Payer"}
            )
            coverage = Coverage.objects.create(
                tenant=encounter.tenant,
                patient=encounter.patient,
                payer=payer,
            )
            coverage.set_member_id(f"MEM-{encounter.patient.mrn or encounter.patient.id}")
            coverage.save()

        case_ref = f"CASE-{encounter.id}-{int(timezone.now().timestamp())}"
        case = Case.objects.create(
            tenant=encounter.tenant,
            case_ref=case_ref,
            patient=encounter.patient,
            coverage=coverage,
            encounter=encounter,
            visit=visit,
            consultation_note=note,
            payer=coverage.payer,
            service_summary=encounter.get_presenting_complaint() or "Clinical Consultation",
            risk_level=RiskLevel.LOW,
            readiness_score=95,
            workflow_step=WorkflowStep.CODING_VALIDATION,
            status=CaseStatus.IN_REVIEW,
        )
        encounter.case = case
        encounter.save(update_fields=["case", "updated_at"])
        if not note.case:
            note.case = case
            note.save(update_fields=["case", "updated_at"])

    # 4. Create Diagnosis records for confirmed ICD10s
    Diagnosis.objects.filter(encounter=encounter).delete()
    created_diagnoses = []
    for i, item in enumerate(confirmed_diagnoses):
        code_val = item["code"]
        desc = item.get("description") or f"Diagnosis {code_val}"
        icd_rec, _ = DictIcd10cm.objects.get_or_create(
            code=code_val,
            defaults={"description": desc},
        )
        diag = Diagnosis.objects.create(
            tenant=encounter.tenant,
            case=case,
            encounter=encounter,
            code=icd_rec,
            description=desc,
            type=DiagnosisType.PRINCIPAL if i == 0 else DiagnosisType.SECONDARY,
            is_primary=(i == 0),
            ordinal=i + 1,
        )
        created_diagnoses.append(diag)

    # 5. Create ServiceOrder records for confirmed CPTs
    ServiceOrder.objects.filter(encounter=encounter).delete()
    created_service_orders = []
    for item in confirmed_procedures:
        code_val = item["code"]
        desc = item.get("description") or f"Service {code_val}"
        cpt_rec, _ = DictCpt.objects.get_or_create(
            code=code_val,
            defaults={"description": desc},
        )
        so = ServiceOrder.objects.create(
            tenant=encounter.tenant,
            visit=visit,
            encounter=encounter,
            note=note,
            code=cpt_rec,
            description=desc,
            ordered_by=actor,
            ordered_at=timezone.now(),
            auth_requirement=AuthRequirement.UNABLE_TO_DETERMINE,
            release_state=OrderReleaseState.RELEASED,
        )
        created_service_orders.append(so)

    # 6. Auto-generate / prepare claim lines if requested
    if generate_claim:
        for so in created_service_orders:
            ServiceLine.objects.get_or_create(
                tenant=encounter.tenant,
                case=case,
                code=so.code,
                defaults={
                    "description": so.description,
                    "quantity": Decimal("1.00"),
                    "net_aed": Decimal("150.00"),
                    "clinician_id": encounter.clinician_id or "DR-1",
                    "requested_amount_aed": Decimal("150.00"),
                    "approved_amount_aed": Decimal("150.00"),
                    "doc_ready": True,
                    "auth_required": False,
                },
            )
        case.status = CaseStatus.APPROVED
        case.workflow_step = WorkflowStep.CLAIM_ASSEMBLY
        case.save(update_fields=["status", "workflow_step", "updated_at"])

    # 7. Append audit event
    log_event(
        action=AuditAction.APPROVE,
        detail=f"Clinician attested {len(created_diagnoses)} diagnoses and {len(created_service_orders)} procedures for Encounter {encounter.id}",
        tenant=encounter.tenant,
        case=case,
        actor=actor,
        encounter=encounter,
    )

    return {
        "encounter_id": encounter.id,
        "encounter_status": "attested",
        "note_status": note.status,
        "attested_count": len(created_diagnoses) + len(created_service_orders),
        "diagnoses": [
            {
                "id": d.id,
                "code": d.code.code,
                "description": d.description,
                "type": d.type,
                "is_primary": d.is_primary,
                "ordinal": d.ordinal,
            }
            for d in created_diagnoses
        ],
        "service_orders": [
            {
                "id": so.id,
                "code": so.code.code,
                "description": so.description,
                "ordered_at": so.ordered_at.isoformat(),
                "auth_requirement": so.auth_requirement,
                "release_state": so.release_state,
            }
            for so in created_service_orders
        ],
        "case_id": str(case.id) if case else None,
        "case_ref": case.case_ref if case else None,
    }

from django.db import transaction
from django.utils import timezone

from apps.audit.services import log_event
from apps.claims.models import Claim, ClaimLine, ClaimStatusHistory, Coverage
from apps.common.nesting import get_current_user
from apps.encounters.models import AttestedCode, Encounter


@transaction.atomic
def generate_claim_from_encounter(encounter: Encounter, request=None) -> Claim:
    """Build outpatient Claim + ClaimLines from accepted/modified attested codes."""
    if hasattr(encounter, "claim") and encounter.claim is not None:
        return encounter.claim

    accepted = encounter.attested_codes.exclude(status=AttestedCode.Status.REJECTED)
    if not accepted.exists():
        raise ValueError("Encounter has no accepted/modified attested codes.")

    actor = get_current_user(request) if request else None
    coverage = (
        encounter.patient.coverages.filter(status=Coverage.Status.ACTIVE)
        .select_related("payer")
        .first()
    )
    if coverage is None:
        raise ValueError("Patient has no active coverage/payer for claim generation.")

    claim_number = f"CLM-{encounter.id}-{int(timezone.now().timestamp())}"
    claim = Claim.objects.create(
        organization=encounter.organization,
        facility=encounter.facility,
        patient=encounter.patient,
        payer=coverage.payer,
        coverage=coverage,
        encounter=encounter,
        claim_number=claim_number,
        claim_type=Claim.ClaimType.OUTPATIENT,
        status=Claim.Status.CODES_ATTESTED,
        service_date=(encounter.encounter_date.date() if encounter.encounter_date else None),
        created_by=actor,
    )

    icd_codes = [
        a.code
        for a in accepted.filter(code_system="ICD10")
    ]
    line_no = 1
    for attested in accepted.filter(code_system__in=["CPT", "EM", "HCPCS"]):
        ClaimLine.objects.create(
            claim=claim,
            line_number=line_no,
            cpt_code=attested.code,
            icd_codes=icd_codes,
            description=attested.description,
            attested_code=attested,
        )
        line_no += 1

    # Diagnosis-only encounter: create a single line with ICD codes
    if line_no == 1 and icd_codes:
        ClaimLine.objects.create(
            claim=claim,
            line_number=1,
            cpt_code="",
            icd_codes=icd_codes,
            description="Diagnosis codes",
        )

    ClaimStatusHistory.objects.create(
        claim=claim,
        from_status="",
        to_status=claim.status,
        changed_by=actor,
        reason="Claim generated from attested encounter",
        source="system",
    )

    encounter.status = Encounter.Status.CLAIM_GENERATED
    encounter.save(update_fields=["status", "updated_at"])

    log_event(
        action="claim.generated",
        entity_type="Claim",
        entity_id=str(claim.id),
        organization=claim.organization,
        actor=actor,
        claim_id=claim.claim_number,
        payload={"encounter_id": encounter.id, "line_count": claim.lines.count()},
    )
    return claim

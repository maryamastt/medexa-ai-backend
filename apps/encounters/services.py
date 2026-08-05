from django.db import transaction

from apps.audit.services import log_event
from apps.common.nesting import get_current_user
from apps.encounters.models import AttestedCode, ClinicalFact, Encounter, ProposedCode


@transaction.atomic
def propose_codes(
    encounter: Encounter,
    codes: list[dict],
    facts: list[dict] | None = None,
    request=None,
    *,
    replace: bool = False,
):
    """
    Append (default) or replace proposed codes; optional clinical facts.

    When replace=True, only rows with status=proposed are removed.
    confirmed / rejected proposals are preserved for clinician review history.
    """
    actor = get_current_user(request) if request else None

    replaced_count = 0
    if replace:
        deleted, _ = encounter.proposed_codes.filter(
            status=ProposedCode.Status.PROPOSED
        ).delete()
        replaced_count = deleted

    created_codes = []
    for item in codes:
        created_codes.append(
            ProposedCode.objects.create(
                encounter=encounter,
                code_system=item["code_system"],
                code=item["code"],
                description=item.get("description", ""),
                evidence_text=item.get("evidence_text", ""),
                start_time=item.get("start_time", ""),
                end_time=item.get("end_time", ""),
                confidence=item.get("confidence", 0.0),
                proposed_by=item.get("proposed_by", "system"),
                status=item.get("status", ProposedCode.Status.PROPOSED),
            )
        )

    created_facts = []
    for fact in facts or []:
        created_facts.append(
            ClinicalFact.objects.create(
                encounter=encounter,
                fact_type=fact["fact_type"],
                text=fact["text"],
                evidence_span=fact.get("evidence_span", ""),
                confidence=fact.get("confidence", 0.0),
                source=fact.get("source", "nlp"),
            )
        )

    encounter.status = Encounter.Status.CODES_PROPOSED
    encounter.save(update_fields=["status", "updated_at"])

    log_event(
        action="encounter.propose_codes",
        entity_type="Encounter",
        entity_id=str(encounter.id),
        organization=encounter.organization,
        actor=actor,
        payload={
            "code_count": len(created_codes),
            "fact_count": len(created_facts),
            "replace": replace,
            "replaced_count": replaced_count,
        },
    )
    return created_codes, created_facts


def _resolve_attestation_item(encounter: Encounter, item: dict) -> dict:
    """Normalize one attestation item; resolve code_system/code from ProposedCode when omitted."""
    proposed = None
    proposed_id = item.get("proposed_code_id") or item.get("proposed_code")
    if proposed_id:
        proposed = encounter.proposed_codes.filter(pk=proposed_id).first()

    code_system = item.get("code_system") or (proposed.code_system if proposed else None)
    code = item.get("code") or (proposed.code if proposed else None)
    description = item.get("description")
    if description is None and proposed:
        description = proposed.description
    attested_status = item.get("status", AttestedCode.Status.ACCEPTED)

    if not code_system or not code:
        raise ValueError("Each attestation requires code_system and code.")

    return {
        "proposed": proposed,
        "code_system": code_system,
        "code": code,
        "description": description or "",
        "status": attested_status,
    }


def _validate_confirmed_diagnosis_and_procedure(resolved_items: list[dict]) -> None:
    """
    Attestation requires at least one confirmed diagnosis (ICD10) and
    one confirmed procedure (CPT). Confirmed = accepted or modified.
    """
    confirmed = [
        item
        for item in resolved_items
        if item["status"]
        in (AttestedCode.Status.ACCEPTED, AttestedCode.Status.MODIFIED)
    ]
    has_diagnosis = any(
        item["code_system"] == ProposedCode.CodeSystem.ICD10 for item in confirmed
    )
    has_procedure = any(
        item["code_system"] == ProposedCode.CodeSystem.CPT for item in confirmed
    )
    if not has_diagnosis:
        raise ValueError(
            "At least one confirmed diagnosis code (ICD10) is required."
        )
    if not has_procedure:
        raise ValueError(
            "At least one confirmed procedure code (CPT) is required."
        )


@transaction.atomic
def attest_codes(encounter: Encounter, items: list[dict], request=None):
    """
    Clinician attestation payload items:
      {proposed_code_id?, code_system, code, description?, status}

    Creates AttestedCode rows for ALP-72 claim assembly and syncs the linked
    ProposedCode.status to confirmed (accepted/modified) or rejected.

    Requires ≥1 confirmed ICD10 and ≥1 confirmed CPT before accepting.
    Codes not included in items are left unchanged (typically status=proposed).
    """
    from apps.accounts.models import User

    actor = get_current_user(request) if request else None
    if actor is None:
        # Prefer the encounter clinician; otherwise a local system user (email auth).
        actor = getattr(encounter, "clinician", None)
    if actor is None:
        actor, _ = User.objects.get_or_create(
            email="system.clinician@medexa.local",
            defaults={
                "full_name": "System Clinician",
                "role": User.Role.CLINICIAN,
                "auth_provider": User.AuthProvider.EMAIL,
            },
        )

    resolved = [_resolve_attestation_item(encounter, item) for item in items]
    _validate_confirmed_diagnosis_and_procedure(resolved)

    created = []
    for item in resolved:
        proposed = item["proposed"]
        attested_status = item["status"]

        created.append(
            AttestedCode.objects.create(
                encounter=encounter,
                proposed_code=proposed,
                clinician=actor,
                code_system=item["code_system"],
                code=item["code"],
                description=item["description"],
                status=attested_status,
            )
        )

        if proposed is not None:
            if attested_status == AttestedCode.Status.REJECTED:
                proposal_status = ProposedCode.Status.REJECTED
            else:
                # accepted / modified → confirmed for clinician review
                proposal_status = ProposedCode.Status.CONFIRMED
            if proposed.status != proposal_status:
                proposed.status = proposal_status
                proposed.save(update_fields=["status", "updated_at"])

    encounter.status = Encounter.Status.ATTESTED
    encounter.save(update_fields=["status", "updated_at"])

    log_event(
        action="encounter.attest",
        entity_type="Encounter",
        entity_id=str(encounter.id),
        organization=encounter.organization,
        actor=actor,
        payload={"attested_count": len(created)},
    )
    return created

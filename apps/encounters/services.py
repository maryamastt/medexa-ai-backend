from django.db import transaction

from apps.audit.services import log_event
from apps.common.nesting import get_current_user
from apps.encounters.models import AttestedCode, ClinicalFact, Encounter, ProposedCode


@transaction.atomic
def propose_codes(encounter: Encounter, codes: list[dict], facts: list[dict] | None = None, request=None):
    """Replace or append proposed codes; optional clinical facts. Stub NLP-ready."""
    actor = get_current_user(request) if request else None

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
        payload={"code_count": len(created_codes), "fact_count": len(created_facts)},
    )
    return created_codes, created_facts


@transaction.atomic
def attest_codes(encounter: Encounter, items: list[dict], request=None):
    """
    Clinician attestation payload items:
      {proposed_code_id?, code_system, code, description?, status}
    """
    from apps.accounts.models import User

    actor = get_current_user(request) if request else None
    if actor is None:
        actor, _ = User.objects.get_or_create(
            email="system.clinician@medexa.local",
            defaults={
                "full_name": "System Clinician",
                "role": User.Role.CLINICIAN,
                "auth_provider": User.AuthProvider.LOCAL,
            },
        )

    created = []
    for item in items:
        proposed = None
        proposed_id = item.get("proposed_code_id") or item.get("proposed_code")
        if proposed_id:
            proposed = encounter.proposed_codes.filter(pk=proposed_id).first()

        code_system = item.get("code_system") or (proposed.code_system if proposed else None)
        code = item.get("code") or (proposed.code if proposed else None)
        description = item.get("description")
        if description is None and proposed:
            description = proposed.description
        status = item.get("status", AttestedCode.Status.ACCEPTED)

        if not code_system or not code:
            raise ValueError("Each attestation requires code_system and code.")

        created.append(
            AttestedCode.objects.create(
                encounter=encounter,
                proposed_code=proposed,
                clinician=actor,
                code_system=code_system,
                code=code,
                description=description or "",
                status=status,
            )
        )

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

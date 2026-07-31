"""
propose_codes_for_fact() is the seam that will later call the real
SapBERT + pgvector retrieval and Jais re-ranking. Everything else always
calls this function, never the RAG pipeline directly.
"""

from apps.ambient_listening.ambient_listening.display_codes import resolve, resolve_pk
from apps.ambient_listening.services import log
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.encounters.models import Encounter

from .models import AttestedCode, CodeSystem, ProposedCode

# Mock candidates, loosely themed around "knee pain" to match the mock
# transcript/fact data upstream -- purely to exercise the schema.
_MOCK_CANDIDATES = [
    (CodeSystem.ICD10CM, "M25.561", "Pain in right knee", 0.91),
    (CodeSystem.ICD10CM, "M25.562", "Pain in left knee", 0.63),
    (CodeSystem.CPT, "99213", "Office/outpatient visit, established patient", 0.88),
]


def propose_codes_for_fact(clinical_fact_id, *, actor="system"):
    """MOCK: returns fixed candidate codes. Replace body with real
    SapBERT retrieval + Jais re-ranking later."""
    fact = resolve(ClinicalFact, clinical_fact_id)

    proposed = []
    for code_system, code, description, confidence in _MOCK_CANDIDATES:
        proposal = ProposedCode.objects.create(
            encounter=fact.encounter,
            clinical_fact=fact,
            code_system=code_system,
            code=code,
            description=description,
            confidence=confidence,
        )
        proposed.append(proposal)

    log(
        "code_proposed",
        actor=actor,
        encounter_id=fact.encounter_id,
        details={
            "clinical_fact_id": str(fact.id),
            "proposed_code_ids": [str(p.id) for p in proposed],
        },
    )
    return proposed


def decide_proposed_code(proposed_code_id, *, decision, actor, notes=""):
    """decision: 'approved' or 'rejected'."""
    proposal = resolve(ProposedCode, proposed_code_id)
    proposal.status = decision
    proposal.save()

    attested = None
    if decision == ProposedCode.Status.APPROVED:
        attested = AttestedCode.objects.create(
            encounter=proposal.encounter,
            proposed_code=proposal,
            code_system=proposal.code_system,
            code=proposal.code,
            description=proposal.description,
            approved_by=actor,
            notes=notes,
        )

    log(
        f"code_{decision}",
        actor=actor,
        encounter_id=proposal.encounter_id,
        details={"proposed_code_id": str(proposal.id), "notes": notes},
    )
    return proposal, attested


def list_proposed_codes(*, encounter_id=None):
    qs = ProposedCode.objects.all()
    if encounter_id:
        qs = qs.filter(encounter_id=resolve_pk(Encounter, encounter_id))
    return qs


def list_attested_codes(*, encounter_id=None):
    qs = AttestedCode.objects.all()
    if encounter_id:
        qs = qs.filter(encounter_id=resolve_pk(Encounter, encounter_id))
    return qs

"""
generate_soap_note() is the single seam that will later call Jais (or another
summarization model) to build SOAP sections from clinical facts. Everything
else always calls this function — never the LLM directly — same pattern as
transcribe_audio_segment() and extract_facts_from_transcript().
"""

from django.core.exceptions import ValidationError
from django.utils import timezone

from apps.ambient_listening.ambient_listening.display_codes import resolve
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.ambient_listening.services import log
from apps.encounters.models import Encounter

from .models import SoapNote

_EDITABLE_SECTIONS = ("subjective", "objective", "assessment", "plan")


def _mock_build_sections(facts) -> dict[str, str]:
    """Canned SOAP text that references extracted facts. Not real clinical logic."""
    if facts:
        fact_lines = [f"- {f.fact_text}" for f in facts]
        bullet_block = "\n".join(fact_lines)
        labels = ", ".join(
            (f.normalized_text or f.fact_text[:40]) for f in facts
        )
    else:
        bullet_block = "- No clinical facts available yet."
        labels = "none"

    return {
        "subjective": (
            "Subjective (mock):\nPatient-reported findings based on extracted facts:\n"
            f"{bullet_block}"
        ),
        "objective": (
            "Objective (mock):\nDocumented clinical observations linked to facts:\n"
            f"{bullet_block}"
        ),
        "assessment": (
            f"Assessment (mock):\nWorking impression from facts ({labels})."
        ),
        "plan": (
            "Plan (mock):\nFollow up on the listed findings; refine after real Jais summarization."
        ),
    }


def generate_soap_note(encounter_id, *, actor="system"):
    """MOCK: build canned SOAP sections from the encounter's ClinicalFacts.

    Replace the body of this function with a real Jais summarization call
    later — views and other services should keep calling only this function.
    """
    encounter = resolve(Encounter, encounter_id)
    facts = list(
        ClinicalFact.objects.filter(encounter=encounter).order_by("created_at")
    )
    sections = _mock_build_sections(facts)

    note, _created = SoapNote.objects.get_or_create(encounter=encounter)
    for key, value in sections.items():
        setattr(note, key, value)
        setattr(note, f"generated_{key}", value)
    note.generated_by = "mock"
    note.generated_at = timezone.now()
    note.is_edited = False
    note.last_edited_by = None
    note.last_edited_at = None
    note.save()
    note.source_clinical_facts.set(facts)

    log(
        "soap_note_generated",
        actor=actor,
        encounter_id=encounter.pk,
        details={
            "soap_note_id": str(note.id),
            "display_code": note.display_code,
            "clinical_fact_ids": [str(f.id) for f in facts],
            "generated_by": note.generated_by,
        },
    )
    from apps.ambient_listening.services import maybe_mark_ready_for_attestation

    maybe_mark_ready_for_attestation(encounter, actor=actor)
    encounter.refresh_from_db()
    return note


def get_soap_note(encounter_id):
    encounter = resolve(Encounter, encounter_id)
    return SoapNote.objects.get(encounter=encounter)


# SOAP edits are locked once the clinician has attested (or a claim was created).
_SOAP_LOCKED_STATUSES = frozenset(
    {
        Encounter.Status.ATTESTED,
        Encounter.Status.CLAIM_GENERATED,
    }
)


def update_soap_note(encounter_id, *, actor, sections: dict):
    encounter = resolve(Encounter, encounter_id)
    if encounter.status in _SOAP_LOCKED_STATUSES:
        raise ValidationError(
            "SOAP note is locked: encounter status is "
            f"'{encounter.status}' (post-attestation)."
        )

    note = SoapNote.objects.get(encounter=encounter)
    changes = {}
    for key in _EDITABLE_SECTIONS:
        if key not in sections or sections[key] is None:
            continue
        old = getattr(note, key)
        new = sections[key]
        if old != new:
            changes[key] = {"old": old, "new": new}
            setattr(note, key, new)

    if not changes:
        return note

    note.is_edited = True
    note.last_edited_by = actor
    note.last_edited_at = timezone.now()
    note.save()

    log(
        "soap_note_edited",
        actor=actor,
        encounter_id=encounter.pk,
        details={
            "soap_note_id": str(note.id),
            "display_code": note.display_code,
            "changed_fields": changes,
        },
    )
    return note

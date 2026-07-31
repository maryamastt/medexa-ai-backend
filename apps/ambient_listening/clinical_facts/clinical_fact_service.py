"""
extract_facts_from_transcript() is the single seam that will later call
scispaCy/medspaCy (English) or Jais (Arabic/mixed) depending on the
transcript segment's detected language. Everything else always calls
this function, never the NLP models directly.
"""

from apps.ambient_listening.ambient_listening.display_codes import resolve, resolve_pk, resolve_pks
from apps.ambient_listening.services import log
from apps.encounters.models import Encounter
from apps.ambient_listening.transcripts.models import TranscriptSegment

from .models import ClinicalFact

# Mock rules: pretend "no"/"لا "/"ما" flips negation, purely to exercise the schema end-to-end.
_NEGATION_MARKERS_EN = ["no ", "denies", "not "]
_NEGATION_MARKERS_AR = ["لا ", "ما عند"]


def _mock_detect_negation(text: str) -> str:
    lowered = text.lower()
    if any(m in lowered for m in _NEGATION_MARKERS_EN) or any(m in text for m in _NEGATION_MARKERS_AR):
        return ClinicalFact.Negation.NEGATED
    return ClinicalFact.Negation.POSITIVE


def extract_facts_from_transcript(transcript_segment_id, *, actor="system"):
    """MOCK: returns a canned fact derived from the transcript text.
    Replace body with real scispaCy/medspaCy/Jais calls later.

    Real version may end up linking a fact to more than one transcript
    segment (e.g. context split across two sentences) -- that's why
    transcript_segments is many-to-many, set with .set() after creation."""
    transcript = resolve(TranscriptSegment, transcript_segment_id)

    fact = ClinicalFact.objects.create(
        encounter=transcript.audio_segment.audio_session.encounter,
        fact_text=transcript.text,
        normalized_text="knee pain",  # mock English concept label
        negation=_mock_detect_negation(transcript.text),
        experiencer=ClinicalFact.Experiencer.PATIENT,
        timing=ClinicalFact.Timing.CURRENT,
        source_language=transcript.language_detected,
        extracted_by="mock",
    )
    fact.transcript_segments.set([transcript])

    log(
        "clinical_fact_created",
        actor=actor,
        encounter_id=fact.encounter_id,
        details={"clinical_fact_id": str(fact.id), "transcript_segment_ids": [str(transcript.id)]},
    )
    return fact


def save_clinical_fact(*, encounter_id, fact_text, transcript_segment_ids=None, normalized_text=None,
                        negation="positive", experiencer="patient", timing="current",
                        source_language="en", extracted_by="manual", actor="system"):
    encounter = resolve(Encounter, encounter_id)
    fact = ClinicalFact.objects.create(
        encounter=encounter,
        fact_text=fact_text,
        normalized_text=normalized_text,
        negation=negation,
        experiencer=experiencer,
        timing=timing,
        source_language=source_language,
        extracted_by=extracted_by,
    )
    if transcript_segment_ids:
        fact.transcript_segments.set(resolve_pks(TranscriptSegment, transcript_segment_ids))

    log(
        "clinical_fact_created",
        actor=actor,
        encounter_id=fact.encounter_id,
        details={"clinical_fact_id": str(fact.id)},
    )
    return fact


def list_clinical_facts(*, encounter_id=None):
    qs = ClinicalFact.objects.all()
    if encounter_id:
        qs = qs.filter(encounter_id=resolve_pk(Encounter, encounter_id))
    return qs

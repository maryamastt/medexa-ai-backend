"""
transcribe_audio_segment() is the one function that will later be swapped
to call the real self-hosted Whisper service. Everything else in the app
(views, other services) only ever calls this function -- never Whisper
directly -- so the swap is a one-file change.
"""

from apps.ambient_listening.ambient_listening.display_codes import resolve, resolve_pk
from apps.ambient_listening.audio.models import AudioSegment
from apps.ambient_listening.services import log
from apps.encounters.models import Encounter

from .models import TranscriptSegment

_MOCK_TRANSCRIPTS = [
    ("Patient reports mild knee pain for the past two days, no swelling.", "en"),
    ("لا يوجد صداع، لكن يوجد ألم خفيف في الركبة منذ يومين", "ar"),
    ("The patient says ما عندهاش وجع بالراس بس عندها كحة", "mixed"),
]


def transcribe_audio_segment(audio_segment_id, *, actor="system"):
    """MOCK: returns a canned transcript. Replace body with a real
    Whisper inference call once the AI layer is connected."""
    audio_segment = resolve(AudioSegment, audio_segment_id)
    index = audio_segment.sequence_number % len(_MOCK_TRANSCRIPTS)
    text, language = _MOCK_TRANSCRIPTS[index]

    transcript = TranscriptSegment.objects.create(
        audio_segment=audio_segment,
        text=text,
        language_detected=language,
        speaker_label=TranscriptSegment.Speaker.UNKNOWN,  # diarization not connected yet
        asr_confidence=0.95,
        model_version="mock-v1",
    )
    log(
        "transcript_saved",
        actor=actor,
        encounter_id=audio_segment.audio_session.encounter_id,
        details={"transcript_segment_id": str(transcript.id), "audio_segment_id": str(audio_segment.id)},
    )
    return transcript


def save_transcript_segment(*, audio_segment_id, text, language_detected, speaker_label="unknown",
                             asr_confidence=None, model_version="manual", actor="system"):
    """For manually saving/correcting a transcript segment, independent of the mock/real ASR call."""
    audio_segment = resolve(AudioSegment, audio_segment_id)
    transcript = TranscriptSegment.objects.create(
        audio_segment=audio_segment,
        text=text,
        language_detected=language_detected,
        speaker_label=speaker_label,
        asr_confidence=asr_confidence,
        model_version=model_version,
    )
    log(
        "transcript_saved",
        actor=actor,
        encounter_id=audio_segment.audio_session.encounter_id,
        details={"transcript_segment_id": str(transcript.id), "audio_segment_id": str(audio_segment.id)},
    )
    return transcript


def list_transcript_segments(*, encounter_id=None, audio_segment_id=None):
    qs = TranscriptSegment.objects.all()
    if encounter_id:
        qs = qs.filter(
            audio_segment__audio_session__encounter_id=resolve_pk(Encounter, encounter_id)
        )
    if audio_segment_id:
        qs = qs.filter(audio_segment_id=resolve_pk(AudioSegment, audio_segment_id))
    return qs

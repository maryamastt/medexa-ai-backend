import hashlib

from django.core.files.storage import default_storage
from django.db import transaction
from django.utils import timezone

from apps.ambient_listening.ambient_listening.display_codes import resolve
from apps.ambient_listening.services import log
from apps.ambient_listening.services import get_encounter

from .models import AudioSegment, AudioSession


def start_session(*, encounter_id, device_info=None, actor="system"):
    encounter = get_encounter(encounter_id)
    session = AudioSession.objects.create(encounter=encounter, device_info=device_info)
    log("audio_session_started", actor=actor, encounter_id=encounter.id,
        details={"audio_session_id": str(session.id)})
    return session


def update_session_status(session_id, *, new_status, actor="system"):
    session = resolve(AudioSession, session_id)
    old_status = session.status
    session.status = new_status
    if new_status in (AudioSession.Status.STOPPED, AudioSession.Status.COMPLETED) and not session.ended_at:
        session.ended_at = timezone.now()
    session.save()
    log(
        "audio_session_status_changed",
        actor=actor,
        encounter_id=session.encounter_id,
        details={"audio_session_id": str(session.id), "from": old_status, "to": new_status},
    )
    return session


def upload_segment(session_id, *, audio_file, start_offset_ms, end_offset_ms,
                    duration_ms, actor="system"):
    """
    Saves the actual audio bytes (local disk for now via Django's default
    storage -- swap to Azure Blob later by changing the STORAGES setting,
    no other code here needs to change). Sequence number is always
    server-assigned, never trusted from the client, so segments are
    guaranteed to be 0, 1, 2, ... with no gaps or duplicates regardless of
    upload timing/order over the network.
    """
    session = resolve(AudioSession, session_id)
    with transaction.atomic():
        # Lock the session row so two segments uploading at nearly the same
        # time can't both grab the same sequence number.
        session = AudioSession.objects.select_for_update().get(id=session.id)
        next_sequence = session.segments.count()

        file_bytes = audio_file.read()
        checksum = hashlib.sha256(file_bytes).hexdigest()
        audio_file.seek(0)

        relative_path = f"encounters/{session.encounter_id}/sessions/{session.id}/segments/{next_sequence}.wav"
        storage_path = default_storage.save(relative_path, audio_file)

        segment = AudioSegment.objects.create(
            audio_session=session,
            sequence_number=next_sequence,
            storage_path=storage_path,
            start_offset_ms=start_offset_ms,
            end_offset_ms=end_offset_ms,
            duration_ms=duration_ms,
            checksum=checksum,
            upload_status=AudioSegment.UploadStatus.UPLOADED,
        )

    log(
        "audio_segment_uploaded",
        actor=actor,
        encounter_id=session.encounter_id,
        details={"audio_segment_id": str(segment.id), "sequence_number": next_sequence},
    )
    return segment


def list_segments(session_id):
    session = resolve(AudioSession, session_id)
    return AudioSegment.objects.filter(audio_session_id=session.id)

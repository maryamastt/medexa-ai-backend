"""Shared ambient helpers that write to Medexa Encounter / AuditEvent."""

from django.utils import timezone

from apps.ambient_listening.ambient_listening.display_codes import resolve
from apps.audit.services import log_event
from apps.encounters.models import Encounter


def get_encounter(encounter_id):
    return resolve(Encounter, encounter_id)


def log(action: str, actor: str = "system", encounter_id=None, details: dict | None = None):
    encounter = None
    entity_id = ""
    organization = None

    if encounter_id is not None:
        if isinstance(encounter_id, Encounter):
            encounter = encounter_id
        else:
            encounter = Encounter.objects.filter(pk=encounter_id).first()
        if encounter is not None:
            entity_id = str(encounter.pk)
            organization = encounter.organization
        else:
            entity_id = str(encounter_id)

    payload = dict(details or {})
    if actor and actor != "system":
        payload.setdefault("actor_label", actor)

    return log_event(
        action=action,
        entity_type="encounter" if entity_id else "ambient",
        entity_id=entity_id,
        organization=organization,
        actor=None,
        actor_type="system" if actor == "system" else "user",
        payload=payload,
        encounter=encounter,
    )


def create_encounter(
    *,
    organization,
    facility,
    patient,
    clinician,
    encounter_date=None,
    primary_language_hint=None,
    care_setting="outpatient",
):
    encounter = Encounter.objects.create(
        organization=organization,
        facility=facility,
        patient=patient,
        clinician=clinician,
        encounter_date=encounter_date or timezone.now(),
        care_setting=care_setting or Encounter.CareSetting.OUTPATIENT,
    )
    log(
        "encounter_created",
        actor=str(getattr(clinician, "pk", clinician)),
        encounter_id=encounter.pk,
        details={"patient_id": patient.pk},
    )
    return encounter


def list_encounters(*, clinician_id=None, status=None):
    qs = Encounter.objects.all()
    if clinician_id:
        qs = qs.filter(clinician_id=clinician_id)
    if status:
        qs = qs.filter(status=status)
    return qs


# Early lifecycle states that may auto-advance to ready_for_attestation.
_PRE_ATTESTATION_STATUSES = frozenset(
    {
        Encounter.Status.SCHEDULED,
        Encounter.Status.IN_PROGRESS,
        Encounter.Status.TRANSCRIBED,
    }
)


def _has_full_transcript(encounter: Encounter) -> bool:
    if (encounter.transcript or "").strip():
        return True
    return bool(encounter.transcript_segments)


def _has_soap_note(encounter: Encounter) -> bool:
    from apps.ambient_listening.soap_notes.models import SoapNote

    note = SoapNote.objects.filter(encounter_id=encounter.pk).first()
    if note is None:
        return False
    return bool(
        (note.subjective or "").strip()
        or (note.objective or "").strip()
        or (note.assessment or "").strip()
        or (note.plan or "").strip()
        or note.generated_at
    )


def maybe_mark_ready_for_attestation(encounter: Encounter, *, actor="system"):
    """
    When both a consultation transcript and a SOAP note exist, advance the
    encounter to ready_for_attestation (if still in an early lifecycle state).
    """
    encounter.refresh_from_db()
    if encounter.status not in _PRE_ATTESTATION_STATUSES:
        return encounter
    if not (_has_full_transcript(encounter) and _has_soap_note(encounter)):
        return encounter
    return update_encounter_status(
        encounter.pk,
        new_status=Encounter.Status.READY_FOR_ATTESTATION,
        actor=actor,
    )


def save_encounter_transcript(encounter_id, *, transcript: str, actor="system"):
    """Store the full consultation transcript on the encounter (session end / import)."""
    encounter = get_encounter(encounter_id)
    encounter.transcript = transcript or ""
    if not encounter.started_at:
        encounter.started_at = timezone.now()
    if encounter.status == Encounter.Status.SCHEDULED:
        encounter.status = Encounter.Status.IN_PROGRESS
    encounter.save()
    log(
        "encounter_transcript_saved",
        actor=actor,
        encounter_id=encounter.pk,
        details={"transcript_chars": len(encounter.transcript or "")},
    )
    return maybe_mark_ready_for_attestation(encounter, actor=actor)


_STATUSES_REQUIRING_ATTESTATION_FLOW = frozenset(
    {
        Encounter.Status.ATTESTED,
        Encounter.Status.CLAIM_GENERATED,
    }
)


def update_encounter_status(encounter_id, *, new_status, actor="system"):
    """
    General status PATCH helper. Terminal statuses that imply attestation /
    claim generation must go through those flows, not this endpoint.
    """
    if new_status in _STATUSES_REQUIRING_ATTESTATION_FLOW:
        raise ValueError(
            "This status can only be set through the attestation endpoint."
        )

    encounter = get_encounter(encounter_id)
    old_status = encounter.status
    encounter.status = new_status

    if new_status == Encounter.Status.IN_PROGRESS and not encounter.started_at:
        encounter.started_at = timezone.now()
    if new_status == Encounter.Status.CANCELLED and not encounter.ended_at:
        encounter.ended_at = timezone.now()

    encounter.save()
    log(
        "encounter_status_changed",
        actor=actor,
        encounter_id=encounter.pk,
        details={"from": old_status, "to": new_status},
    )
    return encounter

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
    primary_language_hint=Encounter.Language.UNKNOWN,
    care_setting="outpatient",
):
    encounter = Encounter.objects.create(
        organization=organization,
        facility=facility,
        patient=patient,
        clinician=clinician,
        encounter_date=encounter_date or timezone.now(),
        primary_language_hint=primary_language_hint or Encounter.Language.UNKNOWN,
        care_setting=care_setting or "outpatient",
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


def update_encounter_status(encounter_id, *, new_status, actor="system"):
    encounter = get_encounter(encounter_id)
    old_status = encounter.status
    encounter.status = new_status

    if new_status == Encounter.Status.IN_PROGRESS and not encounter.started_at:
        encounter.started_at = timezone.now()
    if new_status == Encounter.Status.COMPLETED and not encounter.ended_at:
        encounter.ended_at = timezone.now()

    encounter.save()
    log(
        "encounter_status_changed",
        actor=actor,
        encounter_id=encounter.pk,
        details={"from": old_status, "to": new_status},
    )
    return encounter

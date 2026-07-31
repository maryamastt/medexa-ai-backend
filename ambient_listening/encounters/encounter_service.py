"""
All business logic for encounters lives here, not in views.
Views only translate HTTP <-> these functions.
"""

from django.utils import timezone

from ambient_listening.display_codes import resolve
from audit.audit_service import log

from .models import Encounter


def create_encounter(*, patient_id, clinician_id, clinic_id=None, primary_language_hint="unknown"):
    encounter = Encounter.objects.create(
        patient_id=patient_id,
        clinician_id=clinician_id,
        clinic_id=clinic_id,
        primary_language_hint=primary_language_hint,
    )
    log("encounter_created", actor=clinician_id, encounter_id=encounter.id,
        details={"patient_id": patient_id})
    return encounter


def get_encounter(encounter_id):
    return resolve(Encounter, encounter_id)


def list_encounters(*, clinician_id=None, status=None):
    qs = Encounter.objects.all()
    if clinician_id:
        qs = qs.filter(clinician_id=clinician_id)
    if status:
        qs = qs.filter(status=status)
    return qs


def update_status(encounter_id, *, new_status, actor="system"):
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
        encounter_id=encounter.id,
        details={"from": old_status, "to": new_status},
    )
    return encounter

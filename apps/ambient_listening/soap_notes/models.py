import uuid

from django.db import models

from apps.ambient_listening.ambient_listening.display_codes import DisplayCodedMixin
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.encounters.models import Encounter


class SoapNote(DisplayCodedMixin):
    """
    Structured SOAP note for an ambient encounter.

    related_name is ambient_soap_note (not soap_note) because Medexa's
    Encounter already has a TextField named soap_note.
    """

    DISPLAY_CODE_PREFIX = "SN"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter = models.OneToOneField(
        Encounter,
        on_delete=models.CASCADE,
        related_name="ambient_soap_note",
    )
    # Current (possibly clinician-edited) sections — what is used/exported.
    subjective = models.TextField(blank=True, default="")
    objective = models.TextField(blank=True, default="")
    assessment = models.TextField(blank=True, default="")
    plan = models.TextField(blank=True, default="")
    # Untouched original AI output, preserved for audit after edits.
    generated_subjective = models.TextField(blank=True, default="")
    generated_objective = models.TextField(blank=True, default="")
    generated_assessment = models.TextField(blank=True, default="")
    generated_plan = models.TextField(blank=True, default="")
    source_clinical_facts = models.ManyToManyField(
        ClinicalFact,
        blank=True,
        related_name="soap_notes",
    )
    generated_by = models.CharField(max_length=50, default="mock")
    generated_at = models.DateTimeField(null=True, blank=True)
    last_edited_by = models.CharField(max_length=100, null=True, blank=True)
    last_edited_at = models.DateTimeField(null=True, blank=True)
    is_edited = models.BooleanField(default=False)

    class Meta:
        ordering = ["-generated_at"]

    def __str__(self):
        return f"SoapNote {self.display_code or self.id} for {self.encounter_id}"

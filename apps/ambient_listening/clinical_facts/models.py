import uuid

from django.db import models

from apps.ambient_listening.ambient_listening.display_codes import DisplayCodedMixin
from apps.encounters.models import Encounter
from apps.ambient_listening.transcripts.models import TranscriptSegment


class ClinicalFact(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "CF"

    class Negation(models.TextChoices):
        POSITIVE = "positive", "Positive"
        NEGATED = "negated", "Negated"

    class Experiencer(models.TextChoices):
        PATIENT = "patient", "Patient"
        FAMILY = "family", "Family member"
        OTHER = "other", "Other"

    class Timing(models.TextChoices):
        CURRENT = "current", "Current"
        PAST = "past", "Past"
        PLANNED = "planned", "Planned"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="ambient_clinical_facts"
    )
    # Many-to-many, not a single FK: a fact can be grounded in more than one
    # segment (e.g. negation context split across two sentences: "no
    # headache" in one segment, "but knee pain" in the next). This is also
    # what the audit trail / hallucination-check reads from -- every fact
    # must be traceable back to the segment(s) it actually came from.
    transcript_segments = models.ManyToManyField(
        TranscriptSegment, blank=True, related_name="clinical_facts",
    )
    # Original wording, verbatim -- this is the evidence shown to the doctor.
    fact_text = models.TextField()
    # Short English concept label, used only for downstream matching -- never
    # replaces fact_text in anything shown to the doctor.
    normalized_text = models.TextField(blank=True, null=True)
    negation = models.CharField(max_length=10, choices=Negation.choices, default=Negation.POSITIVE)
    experiencer = models.CharField(max_length=10, choices=Experiencer.choices, default=Experiencer.PATIENT)
    timing = models.CharField(max_length=10, choices=Timing.choices, default=Timing.CURRENT)
    source_language = models.CharField(max_length=10, default="en")
    # "mock", later "scispacy", "jais", etc. -- part of the audit trail.
    extracted_by = models.CharField(max_length=50, default="mock")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        return f"ClinicalFact {self.display_code or ''}({self.fact_text[:40]!r})"

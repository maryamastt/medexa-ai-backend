import uuid

from django.db import models

from apps.ambient_listening.ambient_listening.display_codes import DisplayCodedMixin
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.encounters.models import Encounter


class CodeSystem(models.TextChoices):
    ICD10CM = "icd10cm", "ICD-10-CM"
    CPT = "cpt", "CPT"


class ProposedCode(DisplayCodedMixin):
    DISPLAY_CODE_PREFIX = "PC"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="ambient_proposed_codes"
    )
    clinical_fact = models.ForeignKey(
        ClinicalFact,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="proposed_codes",
    )
    code_system = models.CharField(max_length=10, choices=CodeSystem.choices)
    code = models.CharField(max_length=20)
    description = models.CharField(max_length=255)
    confidence = models.FloatField()
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-confidence"]

    def __str__(self):
        return f"{self.display_code or ''} {self.code_system}:{self.code} ({self.status})"


class AttestedCode(DisplayCodedMixin):
    """Created only when a doctor approves a ProposedCode. This is the
    final, claim-ready record -- ProposedCode.status alone is not enough
    to generate a claim from, since a proposal can be pending or rejected."""

    DISPLAY_CODE_PREFIX = "AC"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="ambient_attested_codes"
    )
    proposed_code = models.OneToOneField(
        ProposedCode, on_delete=models.SET_NULL, null=True, blank=True, related_name="attestation"
    )
    code_system = models.CharField(max_length=10, choices=CodeSystem.choices)
    code = models.CharField(max_length=20)
    description = models.CharField(max_length=255)
    approved_by = models.CharField(max_length=100)
    notes = models.TextField(blank=True, null=True)
    decided_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-decided_at"]

    def __str__(self):
        return f"AttestedCode {self.display_code or ''} {self.code_system}:{self.code} by {self.approved_by}"

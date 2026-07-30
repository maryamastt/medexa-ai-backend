from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.claims.models import Claim
from apps.encounters.models import Encounter


class Document(TimeStampedModel):
    class DocKind(models.TextChoices):
        CLINICAL_NOTE = "clinical_note", "Clinical Note"
        LAB_REPORT = "lab_report", "Lab Report"
        IMAGING = "imaging", "Imaging"
        REFERRAL = "referral", "Referral"
        PAYER_DOC = "payer_doc", "Payer Document"
        OTHER = "other", "Other"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="documents"
    )
    claim = models.ForeignKey(
        Claim,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="documents",
    )
    encounter = models.ForeignKey(
        Encounter,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="documents",
    )
    kind = models.CharField(max_length=64, choices=DocKind.choices, default=DocKind.OTHER)
    title = models.CharField(max_length=255)
    file = models.FileField(upload_to="documents/")
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="uploaded_documents",
    )

    class Meta:
        db_table = "documents"

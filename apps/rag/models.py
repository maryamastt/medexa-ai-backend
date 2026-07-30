from django.db import models

from apps.accounts.models import Organization, TimeStampedModel


class KnowledgeDocument(TimeStampedModel):
    class DocType(models.TextChoices):
        ICD10 = "icd10", "ICD-10"
        CPT = "cpt", "CPT/HCPCS"
        DHA = "dha", "DHA Rules"
        DHPO = "dhpo", "DHPO / eClaimLink"
        PAYER = "payer", "Payer Policy"
        HOSPITAL = "hospital", "Hospital Policy"
        LEARNED = "learned", "Learned Rules"

    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="knowledge_documents",
    )
    title = models.CharField(max_length=255)
    doc_type = models.CharField(max_length=32, choices=DocType.choices)
    source_name = models.CharField(max_length=255, blank=True, default="")
    file = models.FileField(upload_to="knowledge/", blank=True)
    raw_text = models.TextField(blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "knowledge_documents"

    def __str__(self):
        return self.title


class EmbeddingChunk(TimeStampedModel):
    document = models.ForeignKey(
        KnowledgeDocument, on_delete=models.CASCADE, related_name="chunks"
    )
    chunk_index = models.PositiveIntegerField()
    chunk_text = models.TextField()
    embedding = models.JSONField(default=list, blank=True)
    embedding_model = models.CharField(max_length=128, blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "embedding_chunks"
        unique_together = ("document", "chunk_index")
        ordering = ["document_id", "chunk_index"]

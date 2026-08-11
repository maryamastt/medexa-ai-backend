"""
RAG corpus & token vault — finalDatabaseStruct.txt §3.3.15.

Deleted (no target equivalent): KnowledgeDocument.
"""
from __future__ import annotations

from django.db import models
from pgvector.django import HnswIndex, VectorField

from apps.common.enums import RagSource
from apps.common.models import UUIDPrimaryKeyModel


class RagEmbedding(UUIDPrimaryKeyModel):
    """
    pgvector corpus chunk — §3.3.15 rag_embedding.
    tenant NULL = shared regulatory/reference corpus.
    """

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rag_embeddings",
        db_column="tenant_id",
    )
    source_type = models.CharField(max_length=32, choices=RagSource.choices)
    source_id = models.TextField()
    chunk_text = models.TextField()
    embedding = VectorField(dimensions=1024)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rag_embedding"
        indexes = [
            models.Index(fields=["tenant", "source_type"]),
            HnswIndex(
                name="rag_embedding_hnsw_cosine",
                fields=["embedding"],
                m=16,
                ef_construction=64,
                opclasses=["vector_cosine_ops"],
            ),
        ]


EmbeddingChunk = RagEmbedding


class TokenVault(UUIDPrimaryKeyModel):
    """Isolated token→PHI map — §3.3.15 token_vault."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="token_vault_entries",
        db_column="tenant_id",
    )
    token = models.TextField()
    value_enc = models.BinaryField()
    entity_type = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "token_vault"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "token"], name="uniq_token_vault_tenant_token"
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "expires_at"]),
        ]


# Deleted models (no target-schema equivalent): KnowledgeDocument

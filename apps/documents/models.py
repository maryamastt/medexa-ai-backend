"""
Confidential Document Room — finalDatabaseStruct.txt §3.3.17.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import DocKind
from apps.common.fields import CIEmailField
from apps.common.models import UUIDPrimaryKeyModel


class Document(UUIDPrimaryKeyModel):
    """Document Room metadata + storage pointer — §3.3.17 document."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="documents",
        db_column="tenant_id",
    )
    blob_key = models.TextField()
    name = models.TextField()
    kind = models.CharField(max_length=16, choices=DocKind.choices)
    ext = models.TextField()
    size_bytes = models.BigIntegerField(default=0)
    folder = models.TextField(null=True, blank=True)
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "document"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "blob_key"], name="uniq_document_tenant_blob_key"
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "folder"]),
        ]

    def __str__(self):
        return self.name


class DocumentAccessLog(UUIDPrimaryKeyModel):
    """Cookie-gated Document Room access audit — §3.3.17."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="document_access_logs",
        db_column="tenant_id",
    )
    document = models.ForeignKey(
        Document,
        on_delete=models.CASCADE,
        related_name="access_logs",
        db_column="document_id",
    )
    user_email = CIEmailField()
    action = models.TextField(default="view")
    ip = models.GenericIPAddressField(null=True, blank=True)
    occurred_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "document_access_log"
        indexes = [
            models.Index(fields=["tenant", "document", "occurred_at"]),
            models.Index(fields=["user_email"]),
        ]

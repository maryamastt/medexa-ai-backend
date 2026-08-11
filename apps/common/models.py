"""
Shared abstract models matching finalDatabaseStruct.txt §3.1.3.
"""
from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models


class UUIDPrimaryKeyModel(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    class Meta:
        abstract = True


class TimestampedModel(UUIDPrimaryKeyModel):
    """created_at / updated_at — used by global (non-tenant) tables too."""

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class SoftDeleteManager(models.Manager):
    """Default manager excludes soft-deleted rows (§3.1.3: deleted_at IS NULL)."""

    def get_queryset(self):
        return super().get_queryset().filter(deleted_at__isnull=True)


class SoftDeleteModel(TimestampedModel):
    deleted_at = models.DateTimeField(null=True, blank=True)

    objects = SoftDeleteManager()
    all_objects = models.Manager()  # escape hatch: includes soft-deleted rows

    class Meta:
        abstract = True


class AuditedModel(SoftDeleteModel):
    """Full §3.1.3 audit columns (created_by / updated_by as text actor ids)."""

    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        abstract = True


class TenantScopedModel(AuditedModel):
    """Tenant-scoped row with RLS-oriented tenant_id FK."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="%(class)ss",
        db_column="tenant_id",
    )

    class Meta:
        abstract = True


# Back-compat alias so older imports keep resolving during the cutover.
TimeStampedModel = TimestampedModel

# ponytail: enum-backed CharField choices (§3.5) are validated by Django at the
# ORM/serializer layer but not mirrored as Postgres CHECK/ENUM constraints on
# every field — only on the handful the LLD calls out explicitly (case/stay
# readiness_score, authorization_request.approval_likelihood, etc.). Doing this
# for all ~150 choice fields is a mechanical, low-risk follow-up (one
# CheckConstraint per field, generated from the field's `choices`), not done
# here to keep this pass's diff reviewable.

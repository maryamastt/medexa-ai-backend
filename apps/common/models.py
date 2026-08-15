"""
Shared abstract models matching finalDatabaseStruct.txt §3.1.3.
"""
from __future__ import annotations

import uuid
from datetime import timedelta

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


class IdempotencyRecord(models.Model):
    """Durable Idempotency-Key ledger — Medexa-API-Specification §3.6.

    Persisted rather than cached so a key survives a restart or failover, and
    keyed on tenant + endpoint + request fingerprint so a replay can be told
    apart from a genuinely different request wearing the same key.
    """

    IN_PROGRESS = "InProgress"
    COMPLETED = "Completed"

    RETENTION_HOURS = 24

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="idempotency_records",
        db_column="tenant_id",
        null=True,
        blank=True,
    )
    key = models.CharField(max_length=255)
    endpoint = models.CharField(max_length=255)
    fingerprint = models.CharField(max_length=64)
    state = models.CharField(max_length=16, default=IN_PROGRESS)
    response_status = models.IntegerField(null=True, blank=True)
    response_body = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()

    class Meta:
        db_table = "idempotency_record"
        constraints = [
            models.UniqueConstraint(fields=["tenant", "key"], name="uniq_idempotency_tenant_key"),
        ]
        indexes = [models.Index(fields=["expires_at"])]

    @classmethod
    def claim(cls, *, key: str, tenant_id, endpoint: str, fingerprint: str):
        """Returns (record, replay_response). See apps.common.api.idempotent."""
        from django.db import IntegrityError, transaction as _txn
        from django.utils import timezone as _tz
        from rest_framework.response import Response

        from apps.common.api import ApiError, ErrorCode

        now = _tz.now()
        cls.objects.filter(expires_at__lt=now).delete()

        existing = cls.objects.filter(tenant_id=tenant_id, key=key).first()
        if existing is not None:
            if existing.endpoint != endpoint:
                raise ApiError(
                    ErrorCode.IDEMPOTENCY_KEY_REUSED,
                    "This Idempotency-Key was already used on a different endpoint.",
                )
            if existing.fingerprint != fingerprint:
                raise ApiError(
                    ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
                    "This Idempotency-Key is bound to a different request body.",
                )
            if existing.state == cls.IN_PROGRESS:
                raise ApiError(
                    ErrorCode.IDEMPOTENCY_IN_PROGRESS,
                    "The original request with this key is still running. Retry shortly.",
                )
            replay = Response(existing.response_body, status=existing.response_status)
            replay["Idempotency-Replayed"] = "true"
            return existing, replay

        try:
            with _txn.atomic():
                record = cls.objects.create(
                    tenant_id=tenant_id,
                    key=key,
                    endpoint=endpoint,
                    fingerprint=fingerprint,
                    expires_at=now + timedelta(hours=cls.RETENTION_HOURS),
                )
        except IntegrityError:
            # Lost the race to a concurrent request holding the same key.
            raise ApiError(
                ErrorCode.IDEMPOTENCY_IN_PROGRESS,
                "The original request with this key is still running. Retry shortly.",
            ) from None
        return record, None

    def complete(self, response):
        import json

        from rest_framework.utils.encoders import JSONEncoder

        self.state = self.COMPLETED
        self.response_status = response.status_code
        # Store the JSON-primitive form, not the serializer's output: that
        # still holds date/Decimal/UUID objects, and a replay has to return
        # bytes identical to the original response (§3.6), not a re-render of
        # whatever the row now says.
        self.response_body = json.loads(json.dumps(response.data, cls=JSONEncoder))
        self.save(update_fields=["state", "response_status", "response_body"])
        return response

    def release(self):
        """Drop an unfinished claim so the caller can genuinely retry.

        Only a *completed* operation is replayable. A request that failed a
        precondition or a validation rule changed nothing, so leaving its key
        parked IN_PROGRESS would lock the caller out of retrying with the same
        key — which is exactly what a retry-safe client is built to do.
        """
        if self.state == self.IN_PROGRESS:
            self.delete()


class AsyncOperation(models.Model):
    """`OperationStatus` resource behind every 202 — API Specification §3.10/§4.7."""

    PENDING = "PENDING"
    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    AWAITING_HUMAN = "AWAITING_HUMAN"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="async_operations",
        db_column="tenant_id",
        null=True,
        blank=True,
    )
    operation_ref = models.CharField(max_length=64, unique=True)
    kind = models.CharField(max_length=64)
    status = models.CharField(max_length=32, default=PENDING)
    resource_url = models.TextField(blank=True, default="")
    status_url = models.TextField(blank=True, default="")
    error = models.JSONField(null=True, blank=True)
    result = models.JSONField(null=True, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "async_operation"
        indexes = [models.Index(fields=["tenant", "status"])]

    @classmethod
    def open(cls, *, tenant_id, kind: str, resource_url: str, status_path: str):
        ref = f"OP-{uuid.uuid4().hex[:10].upper()}"
        return cls.objects.create(
            tenant_id=tenant_id,
            operation_ref=ref,
            kind=kind,
            resource_url=resource_url,
            status_url=f"{status_path.rstrip('/')}/{ref}",
        )

    def succeed(self, result=None):
        from django.utils import timezone as _tz

        self.status = self.SUCCEEDED
        self.result = result
        self.completed_at = _tz.now()
        self.save(update_fields=["status", "result", "completed_at"])

    def fail(self, code: str, message: str):
        from django.utils import timezone as _tz

        self.status = self.FAILED
        self.error = {"code": code, "message": message, "details": []}
        self.completed_at = _tz.now()
        self.save(update_fields=["status", "error", "completed_at"])


# ponytail: enum-backed CharField choices (§3.5) are validated by Django at the
# ORM/serializer layer but not mirrored as Postgres CHECK/ENUM constraints on
# every field — only on the handful the LLD calls out explicitly (case/stay
# readiness_score, authorization_request.approval_likelihood, etc.). Doing this
# for all ~150 choice fields is a mechanical, low-risk follow-up (one
# CheckConstraint per field, generated from the field's `choices`), not done
# here to keep this pass's diff reviewable.

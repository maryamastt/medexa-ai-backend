"""
Audit & Provenance — finalDatabaseStruct.txt §3.3.14.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import AuditAction
from apps.common.models import UUIDPrimaryKeyModel


class AuditEvent(UUIDPrimaryKeyModel):
    """
    Append-only, hash-chained audit stream — §3.3.14 audit_event.
    INSERT only; save() blocks updates; delete() raises.
    """

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="audit_events",
        db_column="tenant_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="audit_events",
        db_column="case_id",
    )
    actor = models.TextField()
    action = models.CharField(max_length=64, choices=AuditAction.choices)
    detail = models.TextField()
    reason_category = models.ForeignKey(
        "rules.ResolutionCategory",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="reason_category",
        to_field="key",
        related_name="audit_events",
    )
    reason_notes = models.TextField(null=True, blank=True)
    occurred_at = models.DateTimeField(auto_now_add=True)
    # Computed by the trg_audit_event_chain DB trigger (BEFORE INSERT) — the
    # Python-side defaults below are placeholders the trigger always overwrites,
    # so the chain can't be forged by application code, only by the DB itself.
    sequence = models.BigIntegerField(editable=False, default=0)
    prev_hash = models.BinaryField(null=True, blank=True, editable=False)
    hash = models.BinaryField(editable=False, default=bytes)

    class Meta:
        db_table = "audit_event"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "sequence"], name="uniq_audit_event_tenant_sequence"
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "occurred_at"]),
            models.Index(fields=["case"]),
        ]
        ordering = ["tenant", "sequence"]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValueError("AuditEvent is append-only and cannot be updated.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("AuditEvent is append-only and cannot be deleted.")


class Provenance(UUIDPrimaryKeyModel):
    """FHIR Provenance analog — §3.3.14 provenance."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="provenances",
        db_column="tenant_id",
    )
    resource_type = models.TextField()
    resource_id = models.UUIDField()
    source = models.TextField()
    agent = models.TextField(null=True, blank=True)
    model_invocation = models.ForeignKey(
        "agents.ModelInvocationLog",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="model_invocation_id",
        related_name="provenances",
    )
    rule_ids = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "provenance"
        indexes = [
            models.Index(fields=["tenant", "resource_type", "resource_id"]),
            models.Index(fields=["model_invocation"]),
        ]

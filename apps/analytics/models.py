"""
Notifications, Impact & Analytics — finalDatabaseStruct.txt §3.3.16.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import NotificationKind
from apps.common.models import UUIDPrimaryKeyModel


class ImpactMetric(UUIDPrimaryKeyModel):
    """Realized business impact for a period — §3.3.16 impact_metric."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="impact_metrics",
        db_column="tenant_id",
    )
    period = models.TextField()
    recovered_value_aed = models.DecimalField(
        max_digits=14, decimal_places=2, default=0
    )
    denials_prevented = models.IntegerField(default=0)
    fines_avoided_aed = models.DecimalField(
        max_digits=14, decimal_places=2, default=0
    )
    hours_saved = models.DecimalField(max_digits=12, decimal_places=1, default=0)
    computed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "impact_metric"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "period"], name="uniq_impact_metric_tenant_period"
            )
        ]


class Notification(UUIDPrimaryKeyModel):
    """User-facing top-bar notification — §3.3.16 notification."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="notifications",
        db_column="tenant_id",
    )
    user = models.ForeignKey(
        "accounts.AppUser",
        on_delete=models.CASCADE,
        related_name="notifications",
        db_column="user_id",
    )
    kind = models.CharField(max_length=32, choices=NotificationKind.choices)
    title = models.TextField()
    detail = models.TextField()
    href = models.TextField(null=True, blank=True)
    unread = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "notification"
        indexes = [
            models.Index(fields=["tenant", "user", "unread"]),
            models.Index(fields=["tenant", "created_at"]),
        ]


class DashboardSnapshot(UUIDPrimaryKeyModel):
    """Materialized dashboard metric — §3.3.16 dashboard_snapshot."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="dashboard_snapshots",
        db_column="tenant_id",
    )
    metric_key = models.TextField()
    value = models.DecimalField(max_digits=20, decimal_places=6)
    period = models.TextField()
    computed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "dashboard_snapshot"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "metric_key", "period"],
                name="uniq_dashboard_snapshot_tenant_metric_period",
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "metric_key"]),
        ]

from __future__ import annotations

from django.db import models

from apps.accounts.models import Tenant
from apps.common.models import TenantScopedModel
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
    EdchInboundMessage,
    EdchInboundSource,
)


class IntegrationConnection(TenantScopedModel):
    kind = models.CharField(max_length=64)
    label = models.CharField(max_length=255, blank=True, default="")
    status = models.CharField(max_length=32, default="inactive")
    endpoint_url = models.URLField(blank=True, default="")
    config = models.JSONField(default=dict, blank=True)
    last_ok_at = models.DateTimeField(null=True, blank=True)
    last_error = models.TextField(blank=True, default="")

    class Meta:
        db_table = "integration_connections"
        managed = False

    def __str__(self):
        return f"{self.kind} ({self.tenant})"

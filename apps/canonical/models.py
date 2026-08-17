"""Quarantine only — live clinical rows stay on LLD Chapter 3 tables."""

from __future__ import annotations

from django.db import models

from apps.common.models import TenantScopedModel


class QuarantinedResource(TenantScopedModel):
    """WP-41 holding room. Not the canonical store. Identifiers must be redacted."""

    resource_type = models.TextField()
    issues = models.JSONField(default=list)
    payload = models.JSONField(default=dict)
    profile_version = models.TextField()

    class Meta:
        db_table = "canonical_quarantine"
        indexes = [
            models.Index(fields=["tenant", "resource_type", "-created_at"]),
        ]
"""
Rules & Exceptions Engine — finalDatabaseStruct.txt §3.3.10.

Deleted (no target equivalent): RuleCitation.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import (
    RegulatoryAuthority,
    RegulatoryCategory,
    RuleSource,
    RuleStatus,
    WorkflowStep,
)
from apps.common.models import SoftDeleteModel, UUIDPrimaryKeyModel


class Rule(SoftDeleteModel):
    """
    Rules Engine entry. tenant NULL = Medexa-global; non-null = tenant-scoped.
    SoftDeleteModel + nullable tenant (not TenantScopedModel) — §3.3.10.
    """

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
        db_column="tenant_id",
    )
    code = models.TextField()
    source = models.CharField(
        max_length=32, choices=RuleSource.choices, default=RuleSource.MEDEXA
    )
    payer = models.TextField(null=True, blank=True)
    workflow_step = models.CharField(max_length=32, choices=WorkflowStep.choices)
    scope = models.TextField()
    condition = models.TextField()
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        db_table = "rule"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "code"], name="uniq_rule_tenant_code"
            )
        ]
        indexes = [
            models.Index(fields=["payer", "workflow_step"]),
            models.Index(fields=["status"]),
        ]

    def __str__(self):
        return self.code

    @property
    def rule_code(self):
        return self.code


class RuleVersion(UUIDPrimaryKeyModel):
    """Immutable versioned rule definition — §3.3.10 rule_version."""

    rule = models.ForeignKey(
        Rule,
        on_delete=models.CASCADE,
        related_name="versions",
        db_column="rule_id",
    )
    version = models.IntegerField()
    ruleset_version = models.TextField()
    effective_date = models.DateField()
    definition = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rule_version"
        constraints = [
            models.UniqueConstraint(
                fields=["rule", "version"], name="uniq_rule_version"
            )
        ]
        indexes = [
            models.Index(fields=["rule", "effective_date"]),
        ]


class BrvrRule(SoftDeleteModel):
    """eClaimLink BRVR register row (global) — §3.3.10."""

    ecl_vr_id = models.TextField(unique=True)
    object = models.TextField()
    element = models.TextField()
    rule = models.TextField()
    transactions = models.JSONField(default=list, blank=True)
    local = models.BooleanField(default=False)

    class Meta:
        db_table = "brvr_rule"
        indexes = [
            models.Index(fields=["object", "element"]),
        ]

    def __str__(self):
        return self.ecl_vr_id


class RegulatoryRule(SoftDeleteModel):
    """DHA/DHIC regulatory ruleset (global) — §3.3.10."""

    key = models.TextField(unique=True)
    category = models.CharField(max_length=32, choices=RegulatoryCategory.choices)
    title = models.TextField()
    short_label = models.TextField(null=True, blank=True)
    citation = models.TextField()
    summary = models.TextField()
    full_text = models.TextField()
    deadline_days = models.IntegerField(null=True, blank=True)
    stages = models.JSONField(null=True, blank=True)
    penalty_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    penalty_note = models.TextField(null=True, blank=True)
    authority = models.CharField(
        max_length=16,
        choices=RegulatoryAuthority.choices,
        default=RegulatoryAuthority.DHA,
    )
    custom = models.BooleanField(default=False)

    class Meta:
        db_table = "regulatory_rule"
        indexes = [
            models.Index(fields=["category"]),
        ]

    def __str__(self):
        return self.key


class AdmissionRule(SoftDeleteModel):
    """Inpatient admission / continued-stay rule — §3.3.10 (nullable tenant)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="admission_rules",
        db_column="tenant_id",
    )
    code = models.TextField()
    payer = models.TextField()
    scope = models.TextField()
    condition = models.TextField()
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        db_table = "admission_rule"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "code"], name="uniq_admission_rule_tenant_code"
            )
        ]
        indexes = [
            models.Index(fields=["payer"]),
        ]

    def __str__(self):
        return self.code


class ResolutionCategory(UUIDPrimaryKeyModel):
    """WP-66 override / divergence-resolution category lookup (global) — §3.3.10."""

    key = models.TextField(unique=True)
    label = models.TextField()
    rules_engine_change = models.BooleanField(default=False)
    sort_order = models.IntegerField(default=0)

    class Meta:
        db_table = "resolution_category"
        ordering = ["sort_order", "key"]

    def __str__(self):
        return self.key


# Deleted models (no target-schema equivalent): RuleCitation

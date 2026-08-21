"""
apps/rules/models.py

Rules & Exceptions Engine — Medexa LLD §3.3.10 (pp.41-45), SOW Group K
(WP-99..WP-106), API Spec §5.10.

Six tables: Rule, RuleVersion, BrvrRule, RegulatoryRule, AdmissionRule,
ResolutionCategory. Built from the BIG 4 documents directly — no prior
Group K code referenced.
"""
from __future__ import annotations

import uuid

from django.db import models
from django.utils import timezone

from apps.common.enums import (
    RegulatoryAuthority,
    RegulatoryCategory,
    RuleLayerOutcome,
    RuleSource,
    RuleStatus,
    WorkflowStep,
)


class Rule(models.Model):
    """
    Medexa business rules + WP-106 learned rules — LLD §3.3.10 (pp.41-42).

    tenant is nullable on purpose: NULL means "Medexa-global" (applies to
    every tenant), a real value means "this one tenant only" — LLD's own
    wording for this column.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        db_column="tenant_id",
        related_name="rules",
    )
    code = models.TextField()
    source = models.CharField(
        max_length=32, choices=RuleSource.choices, default=RuleSource.MEDEXA
    )
    payer = models.TextField(null=True, blank=True)
    workflow_step = models.CharField(max_length=32, choices=WorkflowStep.choices)
    scope = models.TextField()
    # blank=True matches AdmissionRule.condition (LLD p.44) and the domain
    # meaning of an empty condition: "no extra boolean gate beyond
    # scope/payer/workflow_step matching". evaluate_condition("") returns True,
    # so a blank condition is a legitimate always-applies rule, not missing data.
    condition = models.TextField(blank=True, default="")
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "rule"
        constraints = [
            models.UniqueConstraint(fields=["tenant", "code"], name="uniq_rule_tenant_code"),
        ]
        indexes = [
            models.Index(fields=["payer", "workflow_step"]),
            models.Index(fields=["status"]),
        ]

    def __str__(self) -> str:
        return self.code


class RuleVersion(models.Model):
    """
    Effective-dated, append-only version of a Rule's machine-checkable
    logic — LLD §3.3.10 (pp.42-43) column list + API Spec §5.10 (p.73)
    flat field shape for what LLD's `definition` jsonb documents but
    leaves abstract.

    Never edited once created. Publishing a new version is the only way
    to change a rule's logic, and it closes out the previous version's
    effective_to — this is what makes every past decision replayable
    against the exact text that produced it (API Spec p.75: "no PATCH
    on rule logic anywhere").
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    rule = models.ForeignKey(
        Rule,
        on_delete=models.CASCADE,
        db_column="rule_id",
        related_name="versions",
    )
    version = models.IntegerField()
    ruleset_version = models.TextField()
    effective_date = models.DateField()
    effective_to = models.DateField(null=True, blank=True)
    condition = models.TextField(blank=True, default="")
    outcome = models.CharField(max_length=32, choices=RuleLayerOutcome.choices)
    reason_code = models.CharField(max_length=64, blank=True, default="")
    text = models.TextField(null=True, blank=True)
    definition = models.JSONField(null=True, blank=True)
    published_by = models.CharField(max_length=128, blank=True, default="")
    published_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rule_version"
        constraints = [
            models.UniqueConstraint(fields=["rule", "version"], name="uniq_rule_version"),
        ]
        indexes = [
            models.Index(fields=["rule", "effective_date"]),
        ]

    def __str__(self) -> str:
        return f"{self.rule_id}:v{self.version}"


class BrvrRule(models.Model):
    """
    DHA eClaimLink BRVR validation register — LLD §3.3.10 (p.43), SOW
    WP-102. Global (no tenant column at all — this register is the same
    for every tenant). Imported verbatim from the official eClaimLink
    register and never mutated in place; a locally added check is a
    separate row with local=True and its own ECL-VR-LOCAL id, never an
    edit to an official row.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    ecl_vr_id = models.TextField(unique=True)
    object = models.TextField()
    element = models.TextField()
    rule = models.TextField()
    transactions = models.JSONField(default=list, blank=True)
    local = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "brvr_rule"
        indexes = [
            models.Index(fields=["object", "element"]),
        ]

    def __str__(self) -> str:
        return self.ecl_vr_id


class RegulatoryRule(models.Model):
    """
    DHA/DHIC regulatory citation register — LLD §3.3.10 (pp.43-44), SOW
    WP-103. Global, official entries read-only (custom=False), imported
    verbatim from the source law/resolution/circular — same
    immutable-seed-plus-flagged-local-copy pattern as BrvrRule.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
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
        max_length=16, choices=RegulatoryAuthority.choices, default=RegulatoryAuthority.DHA
    )
    custom = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "regulatory_rule"
        indexes = [
            models.Index(fields=["category"]),
        ]

    def __str__(self) -> str:
        return self.key


class AdmissionRule(models.Model):
    """
    Inpatient admission / continued-stay rule — LLD §3.3.10 (p.44), SOW
    WP-104. Same shape as Rule on purpose, so matching.py can select
    from either table through one shared interface — except payer is
    NOT NULL here, unlike Rule.payer (LLD's own distinction).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        db_column="tenant_id",
        related_name="admission_rules",
    )
    code = models.TextField()
    payer = models.TextField()
    scope = models.TextField()
    condition = models.TextField(blank=True, default="")
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        db_table = "admission_rule"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "code"], name="uniq_admission_rule_tenant_code"
            ),
        ]
        indexes = [
            models.Index(fields=["payer"]),
        ]

    def __str__(self) -> str:
        return self.code


class ResolutionCategory(models.Model):
    """
    WP-66 divergence-resolution category lookup — LLD §3.3.10/§3.3.11
    (pp.44-45). A real database table with real rows, not a Python enum
    with choices= — LLD's own words: "modelled as a lookup table (not
    an ENUM) because rows carry the rules_engine_change flag".
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    key = models.TextField(unique=True)
    label = models.TextField()
    rules_engine_change = models.BooleanField(default=False)
    sort_order = models.IntegerField(default=0)

    class Meta:
        db_table = "resolution_category"
        ordering = ["sort_order", "key"]

    def __str__(self) -> str:
        return self.key
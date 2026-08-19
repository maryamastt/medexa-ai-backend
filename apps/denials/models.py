"""
Denial, Appeals & Recovery — finalDatabaseStruct.txt §3.3.9.

Models: DenialCase, Appeal, ComplaintCase, RecoveryCase, HicalReport.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import (
    AppealAuthor,
    AppealStatus,
    ComplaintCategory,
    ComplaintIntakeSource,
    ComplaintStatus,
    DenialCategory,
    DenialFamily,
    HicalStatus,
    OutcomeStatus,
    RecoveryReason,
    RecoveryStatus,
    SubrogationTarget,
)
from apps.common.models import TenantScopedModel


class DenialCase(TenantScopedModel):
    """Payer-denied claim entering the appeal pipeline."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="denial_cases",
        db_column="case_id",
    )
    claim_id = models.TextField()
    payer = models.ForeignKey(
        "claims.Payer",
        on_delete=models.PROTECT,
        related_name="denial_cases",
        db_column="payer_id",
    )
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        db_column="denial_code",
        to_field="code",
        related_name="denial_cases",
    )
    root_cause = models.CharField(
        max_length=64, choices=DenialFamily.choices, default=DenialFamily.CODE
    )
    evidence_template_id = models.CharField(max_length=100, null=True, blank=True)
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    deadline_at = models.DateTimeField(null=True, blank=True)
    winnability = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    status = models.CharField(
        max_length=32,
        choices=AppealStatus.choices,
        default=AppealStatus.DRAFT,
    )
    appeal_status_updated_at = models.DateTimeField(null=True, blank=True)
    appeal_draft = models.TextField(null=True, blank=True)
    urgency_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    winnability_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    priority_rank = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    value_at_stake = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    eclaim_payload_id = models.UUIDField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    transaction_reference = models.TextField(null=True, blank=True)
    outcome_status = models.CharField(
        max_length=32,
        choices=OutcomeStatus.choices,
        null=True,
        blank=True,
    )
    outcome_amount = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    time_to_resolution = models.IntegerField(null=True, blank=True)
    impact_roi = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    fwa_flag = models.BooleanField(default=False)
    hical_reference = models.TextField(null=True, blank=True)
    hical_filed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "denial_case"
        indexes = [
            models.Index(fields=["tenant", "claim_id"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["payer"]),
            models.Index(fields=["denial_code"]),
        ]

    def __str__(self):
        return self.claim_id


# Back-compat alias during cutover.
Denial = DenialCase


class Appeal(TenantScopedModel):
    """Drafted/submitted appeal against a denial."""

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="appeals",
        db_column="denial_case_id",
    )
    status = models.CharField(
        max_length=32,
        choices=AppealStatus.choices,
        default=AppealStatus.DRAFT,
    )
    drafted_by = models.CharField(max_length=16, choices=AppealAuthor.choices)
    evidence = models.JSONField(default=list, blank=True)
    regulatory_citation = models.TextField(null=True, blank=True)
    urgency_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    value_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    winnability_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    priority_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    appeal_draft = models.TextField(null=True, blank=True)
    eclaim_payload_id = models.UUIDField(null=True, blank=True)
    transaction_reference = models.TextField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    outcome_status = models.CharField(
        max_length=32,
        choices=OutcomeStatus.choices,
        null=True,
        blank=True
    )
    outcome_at = models.DateTimeField(null=True, blank=True)
    recovered_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    time_to_resolution = models.IntegerField(null=True, blank=True)
    impact_roi = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )

    class Meta:
        db_table = "appeal"
        indexes = [
            models.Index(fields=["tenant", "denial_case"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "priority_score"]),
        ]


class ComplaintCase(TenantScopedModel):
    """Beneficiary/provider complaint or grievance."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="complaint_cases",
        db_column="case_id",
    )
    category = models.CharField(max_length=64, choices=ComplaintCategory.choices)
    detail = models.TextField()
    status = models.CharField(
        max_length=64,
        choices=ComplaintStatus.choices,
        default=ComplaintStatus.LOGGED,
    )
    intake_source = models.CharField(
        max_length=32,
        choices=ComplaintIntakeSource.choices,
        default=ComplaintIntakeSource.MANUAL,
    )
    deadline_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "complaint_case"
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "category"]),
            models.Index(fields=["case"]),
        ]


# Back-compat alias during cutover.
Complaint = ComplaintCase


class RecoveryCase(TenantScopedModel):
    """Payer/DHIC-side recovery (clawback) of a prior payment."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="recovery_cases",
        db_column="case_id",
    )
    reason = models.CharField(max_length=64, choices=RecoveryReason.choices)
    subrogation_target = models.CharField(
        max_length=64,
        choices=SubrogationTarget.choices,
        null=True,
        blank=True,
    )
    status = models.CharField(
        max_length=64,
        choices=RecoveryStatus.choices,
        default=RecoveryStatus.FLAGGED,
    )
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    fwa_flag = models.BooleanField(default=False)
    hical_required = models.BooleanField(default=False)

    class Meta:
        db_table = "recovery_case"
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "reason"]),
            models.Index(fields=["case"]),
        ]


class HicalReport(TenantScopedModel):
    """HICAL report of an FWA recovery to DHIC."""

    recovery_case = models.ForeignKey(
        RecoveryCase,
        on_delete=models.CASCADE,
        related_name="hical_reports",
        db_column="recovery_case_id",
    )
    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="hical_reports",
        db_column="denial_case_id",
    )
    report_ref = models.TextField()
    submitted_to = models.TextField(default="DHIC")
    law_reference = models.TextField(default="Law 11/2013")
    filed_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(
        max_length=32,
        choices=HicalStatus.choices,
        default=HicalStatus.DRAFT,
    )

    class Meta:
        db_table = "hical_report"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "report_ref"],
                name="uniq_hical_report_tenant_report_ref",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "recovery_case"]),
            models.Index(fields=["denial_case"]),
        ]


class EvidenceItem(TenantScopedModel):
    """Evidence collected for an appeal (WP-88)."""

    EVIDENCE_TYPE_CHOICES = [
        ('CLINICAL', 'Clinical'),
        ('COVERAGE', 'Coverage'),
        ('REGULATORY', 'Regulatory'),
        ('AUDIT', 'Audit'),
        ('PEER', 'Peer'),
    ]

    SOURCE_TYPE_CHOICES = [
        ('ENCOUNTER', 'Encounter'),
        ('POLICY', 'Policy'),
        ('RULE', 'Rule'),
        ('AUDIT_RECORD', 'Audit Record'),
    ]

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="evidence_items",
        db_column="denial_case_id",
    )
    evidence_type = models.CharField(max_length=32, choices=EVIDENCE_TYPE_CHOICES)
    source_type = models.CharField(max_length=32, choices=SOURCE_TYPE_CHOICES)
    source_id = models.TextField(null=True, blank=True)
    citation = models.TextField(null=True, blank=True)
    relevance_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    extracted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "evidence_item"
        indexes = [
            models.Index(fields=["tenant", "denial_case"]),
        ]


class AppealAssignment(TenantScopedModel):
    """Skill-based routing for appeal review (WP-96)."""

    STATUS_CHOICES = [
        ('ASSIGNED', 'Assigned'),
        ('IN_REVIEW', 'In Review'),
        ('APPROVED', 'Approved'),
        ('REJECTED', 'Rejected'),
        ('ESCALATED', 'Escalated'),
    ]

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="assignments",
        db_column="denial_case_id",
    )
    # Storing reviewer as UUID/String since Reviewer model might be in another app (like accounts)
    assigned_reviewer_id = models.UUIDField()
    assignment_date = models.DateTimeField(auto_now_add=True)
    assignment_reason = models.CharField(max_length=100, null=True, blank=True)
    status = models.CharField(max_length=32, choices=STATUS_CHOICES, default='ASSIGNED')

    class Meta:
        db_table = "appeal_assignment"
        indexes = [
            models.Index(fields=["tenant", "assigned_reviewer_id"]),
            models.Index(fields=["tenant", "denial_case"]),
        ]


class DenialCaseHistory(TenantScopedModel):
    """Audit trail for denial case state transitions (WP-95)."""

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="history",
        db_column="denial_case_id",
    )
    event_type = models.CharField(max_length=100)
    from_status = models.CharField(max_length=50, null=True, blank=True)
    to_status = models.CharField(max_length=50, null=True, blank=True)
    actor_id = models.UUIDField(null=True, blank=True)
    actor_name = models.TextField(null=True, blank=True)
    action_timestamp = models.DateTimeField(auto_now_add=True)
    reason = models.TextField(null=True, blank=True)
    payload = models.JSONField(null=True, blank=True)
    previous_hash = models.BinaryField(null=True, blank=True)
    event_hash = models.BinaryField(null=True, blank=True)

    class Meta:
        db_table = "denial_case_history"
        indexes = [
            models.Index(fields=["tenant", "denial_case", "action_timestamp"]),
        ]


class HicalSubmission(TenantScopedModel):
    """DHIC FWA / Dispute Submission (WP-93). Group J Core Table."""

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="hical_submissions",
        db_column="denial_case_id",
    )
    submission_reference = models.TextField(unique=True)
    submission_content = models.JSONField(default=dict, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True)
    status = models.CharField(
        max_length=32,
        choices=[
            ("FILED", "Filed"),
            ("ACKNOWLEDGED", "Acknowledged"),
            ("UNDER_INVESTIGATION", "Under Investigation"),
            ("RESOLVED", "Resolved"),
        ],
        default="FILED",
    )
    dhic_response = models.TextField(blank=True, default="")
    response_received_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "hical_submission"
        indexes = [
            models.Index(fields=["tenant", "denial_case"]),
            models.Index(fields=["status"]),
        ]

    def __str__(self):
        return f"{self.submission_reference} ({self.status})"

"""
Reconciliation — finalDatabaseStruct.txt §3.3.8, extended per the reconciliation-agent
design plan (WP-79...86 / SOW Group I) with the columns the physical §3.3.8 tables
don't carry but the agent workflow needs: ingest quality, match linkage, the
WP-86 investigation gate, and the WP-84 disputed-variance lifecycle.

Models: Remittance, RemitLine, Reconciliation, Variance, ReconException.
Deleted (no target equivalent): DenialHandoff, LedgerEntry, ReconciliationReview.
"""
from __future__ import annotations

from django.db import models
from django.utils import timezone

from apps.common.enums import (
    InvestigationStatus,
    ParseStatus,
    ReconExceptionKind,
    ReconExceptionResolution,
    ReconExceptionStatus,
    ReconStatus,
    RemitLineStatus,
    VarianceReasonCode,
    VarianceStatus,
)
from apps.common.models import TenantScopedModel, TimestampedModel, UUIDPrimaryKeyModel


class Remittance(TenantScopedModel):
    """Ingested Remittance.Advice for a submitted claim."""

    claim_submission = models.ForeignKey(
        "claim_submission.ClaimSubmission",
        # PROTECT, not CASCADE: a settled remittance is a financial record under
        # long-lived audit retention (finalDatabaseStruct §3.6.1) and must not
        # disappear because the submission it settles was deleted.
        on_delete=models.PROTECT,
        related_name="remittances",
        db_column="claim_submission_id",
    )
    payment_reference = models.TextField()
    # DHPO transaction reference for the ERA file this advice arrived in.
    # POST /api/remittances/ingest de-duplicates on it (API Specification §5.8),
    # which is what makes a replayed ERA a no-op instead of a double-post.
    # Not unique: one transaction settles many claims, i.e. many rows here.
    transaction_reference = models.TextField(null=True, blank=True)
    id_payer = models.TextField(null=True, blank=True)
    date_settlement = models.DateField()
    xml_s3_key = models.TextField()
    received_at = models.DateTimeField(default=timezone.now)
    # WP-79: "malformed or unparseable ERAs must be trapped and routed to an
    # exception queue ... without corrupting downstream matching logic."
    parse_status = models.CharField(
        max_length=32, choices=ParseStatus.choices, default=ParseStatus.PARSED
    )
    parse_error = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "remittance"
        constraints = [
            # The natural key of a per-claim advice. Without it the ingest's
            # update_or_create on (tenant, payment_reference) alone would let
            # the second claim of a multi-claim ERA overwrite the first's
            # claim_submission link.
            models.UniqueConstraint(
                fields=["tenant", "payment_reference", "claim_submission"],
                name="uniq_remittance_tenant_payref_submission",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "claim_submission"]),
            models.Index(fields=["payment_reference"]),
            models.Index(fields=["tenant", "parse_status"]),
            models.Index(fields=["tenant", "transaction_reference"]),
        ]


class RemitLine(UUIDPrimaryKeyModel):
    """Per-activity settlement line from a remittance (tenant + created_at only)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="remit_lines",
        db_column="tenant_id",
    )
    remittance = models.ForeignKey(
        Remittance,
        on_delete=models.CASCADE,
        related_name="lines",
        db_column="remittance_id",
    )
    activity_id = models.TextField()
    code = models.TextField()
    net_aed = models.DecimalField(max_digits=12, decimal_places=2)
    payment_amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="denial_code",
        to_field="code",
        related_name="remit_lines",
    )
    status = models.CharField(max_length=32, choices=RemitLineStatus.choices)
    # WP-80 match result: set once the line is correlated to the submitted
    # activity by activity_id; NULL = still Unmatched on the ERA side.
    service_line = models.ForeignKey(
        "claims.ServiceLine",
        # PROTECT: this link is the money attribution for a settled activity.
        # SET_NULL would silently turn a reconciled line into an Unmatched one
        # if the service line were ever removed from the claim.
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="service_line_id",
        related_name="remit_lines",
    )
    # ERA adjustment reason (CARC-style text) when present — feeds WP-81's
    # Underpaid (has a reason) vs Short-paid (no stated reason) split.
    adjustment_reason = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "remit_line"
        indexes = [
            models.Index(fields=["tenant", "remittance"]),
            models.Index(fields=["denial_code"]),
            models.Index(fields=["service_line"]),
        ]


class Reconciliation(TenantScopedModel):
    """Billed-vs-paid reconciliation for a claim."""

    case = models.ForeignKey(
        "claims.Case",
        # PROTECT: deleting a case must not silently erase a posted payment.
        on_delete=models.PROTECT,
        related_name="reconciliations",
        db_column="case_id",
    )
    claim_id = models.TextField()
    payer = models.ForeignKey(
        "claims.Payer",
        on_delete=models.PROTECT,
        related_name="reconciliations",
        db_column="payer_id",
    )
    billed_aed = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    paid_aed = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    variance_aed = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(
        max_length=32,
        choices=ReconStatus.choices,
        default=ReconStatus.UNMATCHED,
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    # Explicit link to the source advice (previously inferred via claim_id join).
    remittance = models.ForeignKey(
        "reconciliation.Remittance",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="remittance_id",
        related_name="reconciliations",
    )
    # Provenance of the agent run that produced this rollup.
    agent_decision = models.ForeignKey(
        "agents.AgentDecision",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="agent_decision_id",
        related_name="reconciliations",
    )
    # WP-86 gate: blocks post_payment/finalize while any line is under
    # investigation. 'None' = no exception ever opened for this reconciliation.
    investigation_status = models.CharField(
        max_length=32,
        choices=InvestigationStatus.choices,
        default=InvestigationStatus.NONE,
    )

    class Meta:
        db_table = "reconciliation"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["tenant", "claim_id"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["payer"]),
            models.Index(fields=["tenant", "investigation_status"]),
        ]


class Variance(TenantScopedModel):
    """Disputed-variance case against a reconciliation — WP-84.

    One row per reconciliation while `status = Investigating` (enforced by
    the partial unique constraint below): amount_aed is the *aggregate*
    shortfall across every Underpaid/Short-paid line on that claim, matching
    the Jira/SOW "VarianceCase" — not a per-line record.
    """

    reconciliation = models.ForeignKey(
        Reconciliation,
        # PROTECT: a variance is a tracked dispute over money owed, with its
        # own owner, deadline and appeal — not a detail of the rollup that can
        # be cascaded away with it.
        on_delete=models.PROTECT,
        related_name="variances",
        db_column="reconciliation_id",
    )
    remit_line = models.ForeignKey(
        RemitLine,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="variances",
        db_column="remit_line_id",
    )
    # LLD WP-80: "linked to service_line and remit_line" — primary/first
    # affected line on a multi-line shortfall; full breakdown stays queryable
    # via remit_line.status.
    service_line = models.ForeignKey(
        "claims.ServiceLine",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="service_line_id",
        related_name="variances",
    )
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="denial_code",
        to_field="code",
        related_name="variances",
    )
    reason = models.TextField(null=True, blank=True)
    reason_code = models.CharField(
        max_length=32,
        choices=VarianceReasonCode.choices,
    )
    status = models.CharField(
        max_length=32,
        choices=VarianceStatus.choices,
        default=VarianceStatus.INVESTIGATING,
    )
    owner = models.ForeignKey(
        "accounts.AppUser",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="owner_id",
        related_name="owned_variances",
    )
    due_at = models.DateTimeField(null=True, blank=True)
    resolved_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    routed_to_appeal = models.BooleanField(default=False)
    appeal = models.ForeignKey(
        "denials.Appeal",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="appeal_id",
        related_name="variances",
    )

    class Meta:
        db_table = "variance"
        constraints = [
            # WP-84 DoD: "a duplicate flag on an open case is rejected" — at
            # most one Investigating variance per reconciliation at a time.
            models.UniqueConstraint(
                fields=["reconciliation"],
                condition=models.Q(status=VarianceStatus.INVESTIGATING),
                name="uniq_variance_one_open_per_reconciliation",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "reconciliation"]),
            models.Index(fields=["denial_code"]),
            models.Index(fields=["appeal_id"]),
            models.Index(fields=["tenant", "status", "due_at"]),
        ]


class ReconException(TimestampedModel):
    """WP-86 unmatched-line investigation worklist item.

    No home in finalDatabaseStruct.txt §3.3.8 (that schema has no exception
    queue) — added because an "extra ERA line" or "missing remittance for a
    submitted activity" has no other table to live in: a missing-remit-line
    exception has no remit_line row at all to attach status/notes to.
    """

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="recon_exceptions",
        db_column="tenant_id",
    )
    reconciliation = models.ForeignKey(
        Reconciliation,
        on_delete=models.CASCADE,
        related_name="exceptions",
        db_column="reconciliation_id",
    )
    kind = models.CharField(max_length=32, choices=ReconExceptionKind.choices)
    # Stable identity of the thing under investigation. The remit_line /
    # service_line FKs cannot serve as the dedup key: re-ingesting an ERA
    # deletes and recreates remit_line rows with fresh UUIDs, so a FK-keyed
    # check re-opened an exception that was already triaged. The eClaim
    # Activity ID survives that, and is empty only for ParseFailure (which is
    # about the file, not a line).
    activity_id = models.TextField(blank=True, default="")
    service_line = models.ForeignKey(
        "claims.ServiceLine",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="service_line_id",
        related_name="recon_exceptions",
    )
    remit_line = models.ForeignKey(
        RemitLine,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="remit_line_id",
        related_name="recon_exceptions",
    )
    status = models.CharField(
        max_length=32,
        choices=ReconExceptionStatus.choices,
        default=ReconExceptionStatus.OPEN,
    )
    resolution_kind = models.CharField(
        max_length=32,
        choices=ReconExceptionResolution.choices,
        null=True,
        blank=True,
    )
    resolution_notes = models.TextField(null=True, blank=True)
    resolved_by = models.ForeignKey(
        "accounts.AppUser",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="resolved_by",
        related_name="resolved_recon_exceptions",
    )
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "recon_exception"
        constraints = [
            # One exception per (reconciliation, kind, activity) — enforced in
            # the database so a concurrent rollup cannot slip a duplicate past
            # the service-layer check. ParseFailure rows carry no activity and
            # are legitimately repeatable, so they sit outside the index.
            models.UniqueConstraint(
                fields=["reconciliation", "kind", "activity_id"],
                condition=~models.Q(activity_id=""),
                name="uniq_recon_exception_reconciliation_kind_activity",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "reconciliation"]),
            models.Index(fields=["tenant", "status"]),
        ]

"""
Pre-Authorization — finalDatabaseStruct.txt §3.3.6.

Models: AuthorizationRequest, DocumentRequirement, PriorAuthPolicy.
"""
from __future__ import annotations

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Value
from django.db.models.functions import Coalesce

from apps.common.enums import (
    AuthRequirement,
    DecisionStatus,
    DocumentState,
    PriorAuthRequirement,
    ReviewStatus,
    RuleLayer,
    RuleLayerOutcome,
    SubmissionStatus,
)
from apps.common.models import SoftDeleteModel, TenantScopedModel


class AuthorizationRequest(TenantScopedModel):
    """
    One prior-authorization transaction — WP-173 re-times pre-auth onto the
    service_order (the thing being gated), not the case (which may not exist
    yet: a case is only created after a signed consultation note, per Group R).

    FK is deliberately non-unique (was OneToOneField(Case)): re-assessment
    (POST .../authorization/assess again) creates a new versioned row per the
    API spec ("a re-assessment creates a new version; history is preserved"),
    so one service_order can have many AuthorizationRequest rows over time.
    ServiceOrder.auth_request keeps pointing at whichever one is "current".

    Nullable (not the hard NOT NULL the old `case` column had): the row that
    represents an inpatient/continued-stay pre-auth (WP-70) or an in-flight
    intake parse (WP-61) can legitimately exist for a beat before the
    service_order it belongs to has been resolved/persisted. Enforce
    "must have a service_order before it leaves Draft" at the service layer,
    not with a DB NOT NULL that would block safely landing this migration on
    top of any pre-existing rows.
    """

    service_order = models.ForeignKey(
        "encounters.ServiceOrder",
        on_delete=models.CASCADE,
        related_name="authorization_requests",
        db_column="service_order_id",
        null=True,
        blank=True,
    )
    requirement = models.CharField(max_length=32, choices=AuthRequirement.choices)
    review_status = models.CharField(
        max_length=32,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING,
    )
    submission_status = models.CharField(
        max_length=32,
        choices=SubmissionStatus.choices,
        default=SubmissionStatus.NOT_READY,
    )
    payer_decision = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )
    expires_at = models.DateTimeField(null=True, blank=True)
    approval_likelihood = models.IntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    top_factors = models.JSONField(default=list, blank=True)
    missing_documents = models.JSONField(default=list, blank=True)
    fhir_claimresponse_id = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "authorization_request"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(approval_likelihood__isnull=True)
                | models.Q(approval_likelihood__gte=0, approval_likelihood__lte=100),
                name="chk_authorization_request_approval_likelihood_0_100",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "review_status"]),
            models.Index(fields=["tenant", "service_order"]),
        ]


# Back-compat alias during cutover.
PreAuthRequest = AuthorizationRequest


class RuleLayerResult(TenantScopedModel):
    """
    One rule-layer verdict cited by an authorization request — replaces the
    single authorization_request.cited_rule FK, which could only name one rule
    even though WP-63/64/65 always run three separate deterministic layers
    (Medexa business rules, DHA/NABIDH regulatory rules, AI-learned rules) and
    each layer can itself cite more than one rule.

    Row-per-citation (rather than a JSON array on AuthorizationRequest) keeps
    every citation queryable/indexable and FK-checked against a real
    rule_version, so a retired or edited rule can never silently orphan a
    past decision's evidence trail (LLD append-only audit requirement).
    """

    authorization_request = models.ForeignKey(
        AuthorizationRequest,
        on_delete=models.CASCADE,
        related_name="rule_layer_results",
        db_column="authorization_request_id",
    )
    layer = models.CharField(max_length=32, choices=RuleLayer.choices)
    outcome = models.CharField(max_length=32, choices=RuleLayerOutcome.choices)
    rule = models.ForeignKey(
        "rules.Rule",
        on_delete=models.PROTECT,
        related_name="layer_results",
        db_column="rule_id",
    )
    rule_version = models.ForeignKey(
        "rules.RuleVersion",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="layer_results",
        db_column="rule_version_id",
    )
    reason = models.TextField(blank=True, default="")
    evaluated_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rule_layer_result"
        constraints = [
            models.UniqueConstraint(
                fields=["authorization_request", "layer", "rule"],
                name="uniq_rule_layer_result_request_layer_rule",
            ),
        ]
        indexes = [
            models.Index(fields=["authorization_request", "layer"]),
        ]

    def __str__(self):
        return f"{self.authorization_request_id}:{self.layer}:{self.rule_id}"


class DocumentRequirement(TenantScopedModel):
    """Required document and its readiness for an authorization request."""

    authorization_request = models.ForeignKey(
        AuthorizationRequest,
        on_delete=models.CASCADE,
        related_name="document_requirements",
        db_column="authorization_request_id",
    )
    label = models.TextField()
    state = models.CharField(
        max_length=32,
        choices=DocumentState.choices,
        default=DocumentState.MISSING,
    )
    note = models.TextField(null=True, blank=True)
    supporting_doc = models.ForeignKey(
        "claims.SupportingDoc",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="document_requirements",
        db_column="supporting_doc_id",
    )

    class Meta:
        db_table = "document_requirement"
        indexes = [
            models.Index(fields=["tenant", "authorization_request"]),
        ]


class PriorAuthPolicy(SoftDeleteModel):
    """GLOBAL prior-auth requirement lookup (payer × service). No tenant_id."""

    payer = models.TextField(null=True, blank=True)
    service_code = models.ForeignKey(
        "claims.DictCpt",
        on_delete=models.PROTECT,
        db_column="service_code",
        to_field="code",
        related_name="prior_auth_policies",
    )
    service_label = models.TextField()
    requirement = models.CharField(max_length=32, choices=PriorAuthRequirement.choices)
    condition = models.TextField(null=True, blank=True)
    required_docs = models.JSONField(default=list, blank=True)
    policy_ref = models.TextField()

    class Meta:
        db_table = "prior_auth_policy"
        constraints = [
            models.UniqueConstraint(
                Coalesce("payer", Value("")),
                "service_code",
                name="uniq_prior_auth_policy_payer_service_code",
            ),
        ]
        indexes = [
            models.Index(fields=["service_code"]),
        ]

    def __str__(self):
        payer = self.payer or "DEFAULT"
        return f"{payer}:{self.service_code}={self.requirement}"

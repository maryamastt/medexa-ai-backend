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
    SubmissionStatus,
)
from apps.common.models import SoftDeleteModel, TenantScopedModel


class AuthorizationRequest(TenantScopedModel):
    """One prior-authorization transaction for a case."""

    case = models.OneToOneField(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="authorization_request",
        db_column="case_id",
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
    cited_rule = models.ForeignKey(
        "rules.Rule",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="cited_rule",
        related_name="authorization_requests_cited",
    )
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
        ]


# Back-compat alias during cutover.
PreAuthRequest = AuthorizationRequest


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
    requirement = models.CharField(
        max_length=32, choices=PriorAuthRequirement.choices
    )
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

"""
Tenancy & Identity — finalDatabaseStruct.txt §3.3.1.

Models: Tenant, Facility, AppUser, Role, UserRole, Session, LoginAudit.
Deleted (no target equivalent): OrganizationSettings, OAuthIdentity, IntegrationConnection.
"""
from __future__ import annotations

import uuid

from django.contrib.auth.base_user import BaseUserManager
from django.db import models

from apps.common.enums import AuthEvent, TenantStatus, UserStatus
from apps.common.fields import CIEmailField
from apps.common.models import SoftDeleteModel, TimestampedModel


class Tenant(SoftDeleteModel):
    """Provider organization root. Global (not tenant-scoped)."""

    name = models.TextField()
    slug = models.TextField(unique=True)
    status = models.CharField(
        max_length=32, choices=TenantStatus.choices, default=TenantStatus.ACTIVE
    )
    facility_license = models.TextField(null=True, blank=True)
    region = models.TextField(default="me-central-1")
    kms_key_arn = models.TextField(null=True, blank=True)
    settings = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "tenant"

    def __str__(self):
        return self.name



class Facility(TimestampedModel):
    """Tenant-owned canonical facility identifier used by Visit.facility_id."""

    tenant = models.ForeignKey(
        Tenant,
        on_delete=models.CASCADE,
        related_name="facilities",
        db_column="tenant_id",
    )
    code = models.CharField(max_length=128)
    name = models.TextField()
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "facility"
        ordering = ("name", "code")
        constraints = [
            models.UniqueConstraint(
                fields=("tenant", "code"), name="uniq_facility_tenant_code"
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.code})"


class AppUserManager(BaseUserManager):
    def create_user(self, email, display_name="", tenant=None, **extra):
        if not email:
            raise ValueError("Email is required")
        if tenant is None:
            raise ValueError("tenant is required (app_user.tenant_id is NOT NULL)")
        email = self.normalize_email(email)
        user = self.model(
            email=email, display_name=display_name or email, tenant=tenant, **extra
        )
        user.save(using=self._db)
        return user

    def create_superuser(self, email, display_name="Admin", tenant=None, **extra):
        # Cognito is the IdP; local superuser is for manage.py shell access only.
        extra.setdefault("status", UserStatus.ACTIVE)
        return self.create_user(email, display_name, tenant, **extra)


class AppUser(SoftDeleteModel):
    """
    Platform staff user (tenant-scoped). Cognito is the identity source of truth —
    there is no local password (§3.3.1 lists no `password` column). This model
    implements just enough of Django's user-auth surface (is_authenticated,
    get_username, USERNAME_FIELD) for DRF's IsAuthenticated/get_user_model() to
    work with CognitoJWTAuthentication; PermissionsMixin/password/last_login are
    intentionally omitted (no LLD equivalent).
    """

    tenant = models.ForeignKey(
        Tenant,
        on_delete=models.CASCADE,
        related_name="users",
        db_column="tenant_id",
    )
    cognito_sub = models.TextField(unique=True)
    email = CIEmailField()
    display_name = models.TextField()
    status = models.CharField(
        max_length=32, choices=UserStatus.choices, default=UserStatus.ACTIVE
    )
    mfa_enabled = models.BooleanField(default=False)
    last_login_at = models.DateTimeField(null=True, blank=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    objects = AppUserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["display_name", "cognito_sub", "tenant"]

    class Meta:
        db_table = "app_user"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "email"], name="uniq_app_user_tenant_email"
            )
        ]

    def __str__(self):
        return f"{self.display_name} <{self.email}>"

    # --- Minimal Django-auth-compatible surface (no AbstractBaseUser/password) ---
    is_anonymous = False
    is_authenticated = True

    def get_username(self):
        return self.email

    def natural_key(self):
        return (self.email,)

    @property
    def is_active(self):
        return self.status == UserStatus.ACTIVE and self.deleted_at is None

    @is_active.setter
    def is_active(self, value):
        self.status = UserStatus.ACTIVE if value else UserStatus.DEACTIVATED

    @property
    def is_staff(self):
        # Admin UI gate — derived from role assignment, not a stored column.
        return self.user_roles.filter(role__key="admin").exists()

    @property
    def full_name(self):
        return self.display_name

    @property
    def organization(self):
        return self.tenant

    @organization.setter
    def organization(self, value):
        self.tenant = value

    @property
    def organization_id(self):
        return self.tenant_id

    @organization_id.setter
    def organization_id(self, value):
        self.tenant_id = value

    @property
    def role(self):
        ur = self.user_roles.select_related("role").first()
        return ur.role.key if ur else "reviewer"


# Back-compat alias.
User = AppUser


class Role(models.Model):
    """Global RBAC role definition (Admin / Reviewer)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    key = models.TextField(unique=True)
    name = models.TextField()
    description = models.TextField(null=True, blank=True)
    scopes = models.JSONField(default=list, blank=True)
    is_system = models.BooleanField(default=True)

    class Meta:
        db_table = "role"

    def __str__(self):
        return self.key


class UserRole(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        Tenant, on_delete=models.CASCADE, related_name="user_roles", db_column="tenant_id"
    )
    user = models.ForeignKey(AppUser, on_delete=models.CASCADE, related_name="user_roles")
    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="user_roles")
    assigned_at = models.DateTimeField(auto_now_add=True)
    assigned_by = models.ForeignKey(
        AppUser,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="roles_assigned",
        db_column="assigned_by",
    )

    class Meta:
        db_table = "user_role"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "user", "role"], name="uniq_user_role"
            )
        ]


class Session(models.Model):
    """Durable session audit record (Cognito holds authoritative token state)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        Tenant, on_delete=models.CASCADE, related_name="sessions", db_column="tenant_id"
    )
    user = models.ForeignKey(AppUser, on_delete=models.CASCADE, related_name="sessions")
    token_jti = models.TextField(unique=True)
    issued_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "session"


class LoginAudit(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        Tenant,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="login_audits",
        db_column="tenant_id",
    )
    user = models.ForeignKey(
        AppUser,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="login_audits",
    )
    email_attempted = CIEmailField()
    event = models.CharField(max_length=32, choices=AuthEvent.choices)
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    reason = models.TextField(null=True, blank=True)
    occurred_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "login_audit"
        indexes = [
            models.Index(fields=["tenant", "occurred_at"]),
            models.Index(fields=["email_attempted"]),
        ]


# Deleted models (no target-schema equivalent) — stubs kept so old imports fail loudly
# rather than silently resolving to Nowhere:
# OrganizationSettings, OAuthIdentity, IntegrationConnection

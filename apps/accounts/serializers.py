"""Accounts serializers for tenant identity and canonical facilities."""
from __future__ import annotations

import re
import uuid

from django.db import transaction
from rest_framework import serializers

from apps.accounts.models import AppUser, Facility, Role, Tenant, UserRole
from apps.common.enums import TenantStatus
from apps.common.tenancy import set_tenant_context


class TenantSerializer(serializers.ModelSerializer):
    class Meta:
        model = Tenant
        fields = (
            "id",
            "name",
            "slug",
            "status",
            "facility_license",
            "region",
            "kms_key_arn",
            "settings",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("created_at", "updated_at")


class FacilitySerializer(serializers.ModelSerializer):
    id = serializers.CharField(source="code", read_only=True)

    class Meta:
        model = Facility
        fields = ("id", "name")


# Back-compat alias for old import paths.
OrganizationSerializer = TenantSerializer


class AppUserSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="display_name", read_only=True)
    organization = serializers.UUIDField(source="tenant_id", read_only=True, allow_null=True)
    role = serializers.SerializerMethodField()

    class Meta:
        model = AppUser
        fields = (
            "id",
            "email",
            "display_name",
            "full_name",
            "role",
            "organization",
            "tenant",
            "cognito_sub",
            "status",
            "mfa_enabled",
            "last_login_at",
            "created_at",
        )
        read_only_fields = ("cognito_sub", "last_login_at", "created_at")

    def get_role(self, obj):
        return obj.role


UserSerializer = AppUserSerializer


def _slugify(name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "tenant"
    return f"{base}-{uuid.uuid4().hex[:8]}"


class WorkspaceSignupSerializer(serializers.Serializer):
    """Create tenant + admin AppUser (Cognito may link later via cognito_sub)."""

    full_name = serializers.CharField(max_length=255)
    organization = serializers.CharField(max_length=255)
    email = serializers.EmailField()
    facility_license = serializers.CharField(max_length=64, required=False, allow_blank=True)

    def validate_email(self, value):
        # ponytail: app_user is RLS tenant-scoped (§3.8.3) and this check runs
        # before any tenant is known, so under the restricted medexa_app role
        # it can only ever see rows for the still-unset null-tenant context —
        # i.e. this pre-check silently stops catching cross-tenant duplicates
        # once the app cuts over off the superuser connection. That's a soft
        # UX regression, not a data-integrity one: the DB's real constraint is
        # UNIQUE(tenant_id, email) (email is only unique per-tenant, §3.3.1),
        # which this check was always stricter than. Upgrade path: run this
        # lookup through a bypass-RLS service connection if global duplicate
        # detection across tenants is actually required.
        email = value.lower().strip()
        if AppUser.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return email

    @transaction.atomic
    def create(self, validated_data):
        tenant = Tenant.objects.create(
            name=validated_data["organization"],
            slug=_slugify(validated_data["organization"]),
            status=TenantStatus.ACTIVE,
            facility_license=validated_data.get("facility_license") or None,
            settings={},
        )
        # RLS (§3.8.3): app_user/user_role are tenant-scoped, so writing the
        # first user for a brand-new tenant needs that tenant set as the RLS
        # context before the INSERT — there's no authenticated request to
        # derive it from yet, unlike the normal JWT-authenticated flow.
        set_tenant_context(tenant.id)
        cognito_sub = f"local:{uuid.uuid4()}"
        user = AppUser.objects.create_user(
            email=validated_data["email"],
            display_name=validated_data["full_name"],
            cognito_sub=cognito_sub,
            tenant=tenant,
        )
        role, _ = Role.objects.get_or_create(
            key="admin",
            defaults={"name": "Admin", "scopes": [], "is_system": True},
        )
        UserRole.objects.create(tenant=tenant, user=user, role=role)
        return {"user": user, "organization": tenant, "tenant": tenant}

from django.db import transaction
from rest_framework import serializers

from apps.accounts.models import (
    Emirate,
    Facility,
    Organization,
    OrganizationSettings,
    User,
)


class OrganizationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Organization
        fields = (
            "id",
            "name",
            "legal_name",
            "license_number",
            "trade_license_expiry",
            "emirate",
            "market",
            "country",
            "city",
            "phone",
            "email",
            "website",
            "is_active",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("created_at", "updated_at")


class FacilitySerializer(serializers.ModelSerializer):
    organization_detail = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = Facility
        fields = (
            "id",
            "organization",
            "organization_detail",
            "name",
            "code",
            "emirate",
            "city",
            "address",
            "phone",
            "his_facility_id",
            "is_active",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("created_at", "updated_at", "organization_detail")

    def get_organization_detail(self, obj):
        o = obj.organization
        return {
            "id": o.id,
            "name": o.name,
            "emirate": o.emirate,
            "city": o.city,
        }


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = (
            "id",
            "email",
            "full_name",
            "role",
            "organization",
            "facility",
            "auth_provider",
            "phone",
            "is_active",
            "created_at",
        )
        read_only_fields = ("auth_provider",)


class WorkspaceSignupSerializer(serializers.Serializer):
    """Maps ijaza `/signup`: Full name, Organization, Work email, Password."""

    full_name = serializers.CharField(max_length=255)
    organization = serializers.CharField(max_length=255)
    email = serializers.EmailField()
    password = serializers.CharField(min_length=8, write_only=True)
    emirate = serializers.ChoiceField(
        choices=Emirate.choices, required=False, default=Emirate.DUBAI
    )
    facility_name = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate_email(self, value):
        email = value.lower().strip()
        if User.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return email

    @transaction.atomic
    def create(self, validated_data):
        org = Organization.objects.create(
            name=validated_data["organization"],
            legal_name=validated_data["organization"],
            emirate=validated_data.get("emirate") or Emirate.DUBAI,
            email=validated_data["email"],
        )
        OrganizationSettings.objects.create(organization=org)

        facility_name = validated_data.get("facility_name") or f"{org.name} Main"
        facility = Facility.objects.create(
            organization=org,
            name=facility_name,
            emirate=org.emirate,
            city=org.city,
            code="MAIN",
        )

        user = User.objects.create_user(
            email=validated_data["email"],
            full_name=validated_data["full_name"],
            password=validated_data["password"],
            organization=org,
            facility=facility,
            role=User.Role.ADMIN,
            auth_provider=User.AuthProvider.EMAIL,
            is_staff=True,
        )
        return {
            "user": user,
            "organization": org,
            "facility": facility,
        }

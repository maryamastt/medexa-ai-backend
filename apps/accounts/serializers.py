from django.contrib.auth import authenticate
from django.contrib.auth.password_validation import validate_password
from django.db import transaction
from rest_framework import serializers

from apps.accounts.authentication import issue_access_token
from apps.accounts.models import Facility, Organization, OrganizationSettings, User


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
        )


class FacilitySerializer(serializers.ModelSerializer):
    organization = serializers.PrimaryKeyRelatedField(read_only=True)

    class Meta:
        model = Facility
        fields = (
            "id",
            "organization",
            "name",
            "code",
            "emirate",
            "city",
            "address",
            "phone",
            "his_facility_id",
            "is_active",
            "created_at",
        )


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
            "phone",
            "avatar_url",
            "is_active",
            "auth_provider",
            "created_at",
        )
        read_only_fields = ("auth_provider",)


# Back-compat name
UserProfileSerializer = UserSerializer


class SignupSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=255)
    organization = serializers.CharField(max_length=255)
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, min_length=8)
    role = serializers.ChoiceField(choices=[User.Role.ADMIN, User.Role.CLINICIAN])

    def validate_email(self, value):
        email = value.strip().lower()
        if User.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return email

    def validate_password(self, value):
        validate_password(value)
        return value

    @transaction.atomic
    def create(self, validated_data):
        org = Organization.objects.create(name=validated_data["organization"].strip())
        OrganizationSettings.objects.create(organization=org)
        user = User.objects.create_user(
            email=validated_data["email"],
            password=validated_data["password"],
            full_name=validated_data["full_name"].strip(),
            role=validated_data["role"],
            organization=org,
            auth_provider=User.AuthProvider.LOCAL,
        )
        return user


class SigninSerializer(serializers.Serializer):
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        email = attrs["email"].strip().lower()
        user = authenticate(
            request=self.context.get("request"),
            username=email,
            password=attrs["password"],
        )
        if user is None:
            # authenticate() uses USERNAME_FIELD; also try explicit lookup
            try:
                candidate = User.objects.get(email__iexact=email)
            except User.DoesNotExist:
                raise serializers.ValidationError("Invalid email or password.")
            if not candidate.check_password(attrs["password"]):
                raise serializers.ValidationError("Invalid email or password.")
            if not candidate.is_active:
                raise serializers.ValidationError("Account is inactive.")
            user = candidate
        attrs["user"] = user
        return attrs


def token_response(user: User) -> dict:
    return {
        "access": issue_access_token(user),
        "user": UserSerializer(user).data,
    }

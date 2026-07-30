from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.contrib.auth.models import PermissionsMixin
from django.db import models


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Emirate(models.TextChoices):
    ABU_DHABI = "abu_dhabi", "Abu Dhabi"
    DUBAI = "dubai", "Dubai"
    SHARJAH = "sharjah", "Sharjah"
    AJMAN = "ajman", "Ajman"
    UMM_AL_QUWAIN = "umm_al_quwain", "Umm Al Quwain"
    RAS_AL_KHAIMAH = "ras_al_khaimah", "Ras Al Khaimah"
    FUJAIRAH = "fujairah", "Fujairah"


class Market(models.TextChoices):
    UAE = "AE", "UAE"
    KSA = "SA", "Saudi Arabia"
    OTHER = "OTHER", "Other"


class Organization(TimeStampedModel):
    """Clinic / hospital workspace created at signup."""

    name = models.CharField(max_length=255)
    legal_name = models.CharField(max_length=255, blank=True)
    license_number = models.CharField(max_length=128, blank=True)
    trade_license_expiry = models.DateField(null=True, blank=True)
    emirate = models.CharField(
        max_length=32, choices=Emirate.choices, blank=True, default=Emirate.DUBAI
    )
    market = models.CharField(max_length=8, choices=Market.choices, default=Market.UAE)
    country = models.CharField(max_length=64, default="AE")
    city = models.CharField(max_length=128, blank=True)
    phone = models.CharField(max_length=32, blank=True)
    email = models.EmailField(blank=True)
    website = models.URLField(blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "organizations"

    def __str__(self):
        return self.name


class OrganizationSettings(TimeStampedModel):
    """Admin `/settings` — trust thresholds, shadow mode, notification prefs."""

    organization = models.OneToOneField(
        Organization, on_delete=models.CASCADE, related_name="settings"
    )
    default_agent_mode = models.CharField(
        max_length=32, default="shadow"
    )  # shadow|assist|autonomous
    auto_approve_threshold = models.FloatField(default=0.96)
    graduation_accuracy_assist = models.FloatField(default=0.88)
    graduation_accuracy_autonomous = models.FloatField(default=0.96)
    email_notifications = models.BooleanField(default=True)
    sla_toast_enabled = models.BooleanField(default=True)
    daily_digest_enabled = models.BooleanField(default=False)
    session_timeout_minutes = models.PositiveIntegerField(default=480)

    class Meta:
        db_table = "organization_settings"


class Facility(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="facilities"
    )
    name = models.CharField(max_length=255)
    code = models.CharField(max_length=64, blank=True)
    emirate = models.CharField(
        max_length=32, choices=Emirate.choices, blank=True, default=""
    )
    city = models.CharField(max_length=128, blank=True)
    address = models.CharField(max_length=512, blank=True)
    phone = models.CharField(max_length=32, blank=True)
    his_facility_id = models.CharField(max_length=128, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "facilities"

    def __str__(self):
        return f"{self.name} ({self.organization})"


class UserManager(BaseUserManager):
    def create_user(self, email, full_name="", password=None, **extra):
        if not email:
            raise ValueError("Email is required")
        email = self.normalize_email(email)
        user = self.model(email=email, full_name=full_name or email, **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, full_name="Admin", password=None, **extra):
        extra.setdefault("is_staff", True)
        extra.setdefault("is_superuser", True)
        extra.setdefault("role", User.Role.ADMIN)
        return self.create_user(email, full_name, password, **extra)


class User(AbstractBaseUser, PermissionsMixin, TimeStampedModel):
    """
    Medexa login identity — maps 1:1 to ijaza signup/login.
    Signup fields: full_name, organization (created), email, password.
    Cognito/Google/Microsoft link via cognito_sub + oauth_identities.
    """

    class Role(models.TextChoices):
        ADMIN = "admin", "Admin"
        REVIEWER = "reviewer", "Reviewer"
        CLINICIAN = "clinician", "Clinician"
        AUDITOR = "auditor", "Auditor"

    class AuthProvider(models.TextChoices):
        EMAIL = "email", "Email"
        GOOGLE = "google", "Google"
        MICROSOFT = "microsoft", "Microsoft"
        COGNITO = "cognito", "Cognito"

    email = models.EmailField(unique=True)
    full_name = models.CharField(max_length=255)
    cognito_sub = models.CharField(max_length=128, unique=True, null=True, blank=True)
    auth_provider = models.CharField(
        max_length=32, choices=AuthProvider.choices, default=AuthProvider.EMAIL
    )
    organization = models.ForeignKey(
        Organization,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="users",
    )
    facility = models.ForeignKey(
        Facility,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="users",
    )
    role = models.CharField(max_length=32, choices=Role.choices, default=Role.ADMIN)
    phone = models.CharField(max_length=32, blank=True)
    avatar_url = models.URLField(blank=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    last_login_at = models.DateTimeField(null=True, blank=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    class Meta:
        db_table = "users"

    def __str__(self):
        return f"{self.full_name} <{self.email}> [{self.role}]"

    @property
    def display_name(self):
        return self.full_name


class OAuthIdentity(TimeStampedModel):
    """Google / Microsoft SSO links shown on ijaza login."""

    class Provider(models.TextChoices):
        GOOGLE = "google", "Google"
        MICROSOFT = "microsoft", "Microsoft"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="oauth_identities")
    provider = models.CharField(max_length=32, choices=Provider.choices)
    provider_user_id = models.CharField(max_length=255)
    email = models.EmailField(blank=True)

    class Meta:
        db_table = "oauth_identities"
        unique_together = ("provider", "provider_user_id")


class IntegrationConnection(TimeStampedModel):
    """Admin settings → integrations (DHPO, FHIR, HIS, webhooks)."""

    class Kind(models.TextChoices):
        DHPO = "dhpo", "DHPO / eClaimLink"
        FHIR = "fhir", "FHIR"
        HIS = "his", "HIS / EMR"
        WEBHOOK = "webhook", "Payer webhook"
        CONNECTOR = "connector", "Generic connector"

    class Status(models.TextChoices):
        DISCONNECTED = "disconnected", "Disconnected"
        CONNECTING = "connecting", "Connecting"
        HEALTHY = "healthy", "Healthy"
        DEGRADED = "degraded", "Degraded"
        ERROR = "error", "Error"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="integrations"
    )
    kind = models.CharField(max_length=32, choices=Kind.choices)
    label = models.CharField(max_length=128, blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.DISCONNECTED
    )
    endpoint_url = models.URLField(blank=True)
    config = models.JSONField(default=dict, blank=True)
    last_ok_at = models.DateTimeField(null=True, blank=True)
    last_error = models.TextField(blank=True)

    class Meta:
        db_table = "integration_connections"
        unique_together = ("organization", "kind", "label")

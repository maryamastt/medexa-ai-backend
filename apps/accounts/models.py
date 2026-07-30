from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Organization(TimeStampedModel):
    name = models.CharField(max_length=255)
    legal_name = models.CharField(max_length=255, blank=True, default="")
    license_number = models.CharField(max_length=128, blank=True, default="")
    trade_license_expiry = models.DateField(null=True, blank=True)
    emirate = models.CharField(max_length=64, blank=True, default="")
    market = models.CharField(max_length=64, blank=True, default="UAE")
    country = models.CharField(max_length=64, blank=True, default="AE")
    city = models.CharField(max_length=128, blank=True, default="")
    phone = models.CharField(max_length=64, blank=True, default="")
    email = models.EmailField(blank=True, default="")
    website = models.URLField(blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "organizations"

    def __str__(self):
        return self.name


class OrganizationSettings(TimeStampedModel):
    class AgentMode(models.TextChoices):
        SHADOW = "shadow", "Shadow"
        ASSIST = "assist", "Assist"
        AUTONOMOUS = "autonomous", "Autonomous"

    organization = models.OneToOneField(
        Organization, on_delete=models.CASCADE, related_name="settings"
    )
    default_agent_mode = models.CharField(
        max_length=32, choices=AgentMode.choices, default=AgentMode.SHADOW
    )
    auto_approve_threshold = models.FloatField(default=0.9)
    graduation_accuracy_assist = models.FloatField(default=0.85)
    graduation_accuracy_autonomous = models.FloatField(default=0.95)
    email_notifications = models.BooleanField(default=True)
    sla_toast_enabled = models.BooleanField(default=True)
    daily_digest_enabled = models.BooleanField(default=False)
    session_timeout_minutes = models.PositiveIntegerField(default=60)

    class Meta:
        db_table = "organization_settings"

    def __str__(self):
        return f"Settings for {self.organization}"


class Facility(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="facilities"
    )
    name = models.CharField(max_length=255)
    code = models.CharField(max_length=64, blank=True, default="")
    emirate = models.CharField(max_length=64, blank=True, default="")
    city = models.CharField(max_length=128, blank=True, default="")
    address = models.TextField(blank=True, default="")
    phone = models.CharField(max_length=64, blank=True, default="")
    his_facility_id = models.CharField(max_length=128, blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "facilities"
        verbose_name_plural = "facilities"

    def __str__(self):
        return f"{self.name} ({self.organization})"


class UserManager(BaseUserManager):
    def create_user(self, email, password=None, **extra_fields):
        if not email:
            raise ValueError("Email is required")
        email = self.normalize_email(email)
        user = self.model(email=email, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("is_active", True)
        extra_fields.setdefault("role", User.Role.ADMIN)
        if extra_fields.get("is_staff") is not True:
            raise ValueError("Superuser must have is_staff=True.")
        if extra_fields.get("is_superuser") is not True:
            raise ValueError("Superuser must have is_superuser=True.")
        return self.create_user(email, password, **extra_fields)


class User(AbstractBaseUser, PermissionsMixin, TimeStampedModel):
    class Role(models.TextChoices):
        ADMIN = "admin", "Admin"
        CLINICIAN = "clinician", "Clinician"
        REVIEWER = "reviewer", "Reviewer"
        AUDITOR = "auditor", "Auditor"

    class AuthProvider(models.TextChoices):
        LOCAL = "local", "Local"
        COGNITO = "cognito", "Cognito"

    email = models.EmailField(unique=True)
    full_name = models.CharField(max_length=255, blank=True, default="")
    cognito_sub = models.CharField(max_length=128, blank=True, null=True, unique=True)
    auth_provider = models.CharField(
        max_length=32, choices=AuthProvider.choices, default=AuthProvider.LOCAL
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
    role = models.CharField(max_length=32, choices=Role.choices, default=Role.CLINICIAN)
    phone = models.CharField(max_length=64, blank=True, default="")
    avatar_url = models.URLField(blank=True, default="")
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    last_login_at = models.DateTimeField(null=True, blank=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    class Meta:
        db_table = "users"

    def __str__(self):
        return f"{self.full_name or self.email} [{self.role}]"

    @property
    def display_name(self):
        return self.full_name or self.email


class OAuthIdentity(TimeStampedModel):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="oauth_identities")
    provider = models.CharField(max_length=64)
    provider_user_id = models.CharField(max_length=255)
    email = models.EmailField(blank=True, default="")

    class Meta:
        db_table = "oauth_identities"
        unique_together = ("provider", "provider_user_id")
        verbose_name_plural = "oauth identities"

    def __str__(self):
        return f"{self.provider}:{self.provider_user_id}"


# Back-compat alias used during transition in older imports
UserProfile = User

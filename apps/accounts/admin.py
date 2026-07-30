from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin

from apps.accounts.models import (
    Facility,
    OAuthIdentity,
    Organization,
    OrganizationSettings,
    User,
)


@admin.register(Organization)
class OrganizationAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "license_number", "emirate", "city", "is_active")
    search_fields = ("name", "license_number", "email")
    list_filter = ("is_active", "market", "country")


@admin.register(OrganizationSettings)
class OrganizationSettingsAdmin(admin.ModelAdmin):
    list_display = ("id", "organization", "default_agent_mode", "session_timeout_minutes")
    search_fields = ("organization__name",)


@admin.register(Facility)
class FacilityAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "code", "organization", "city", "is_active")
    search_fields = ("name", "code")
    list_filter = ("is_active", "emirate")
    raw_id_fields = ("organization",)


@admin.register(User)
class UserAdmin(DjangoUserAdmin):
    ordering = ("email",)
    list_display = (
        "id",
        "email",
        "full_name",
        "role",
        "organization",
        "is_staff",
        "is_active",
    )
    search_fields = ("email", "full_name")
    list_filter = ("role", "auth_provider", "is_staff", "is_active")
    filter_horizontal = ("groups", "user_permissions")
    readonly_fields = ("last_login", "created_at", "updated_at")

    fieldsets = (
        (None, {"fields": ("email", "password")}),
        (
            "Profile",
            {"fields": ("full_name", "phone", "avatar_url", "role", "auth_provider", "cognito_sub")},
        ),
        ("Tenancy", {"fields": ("organization", "facility")}),
        (
            "Permissions",
            {"fields": ("is_active", "is_staff", "is_superuser", "groups", "user_permissions")},
        ),
        ("Dates", {"fields": ("last_login", "last_login_at", "created_at", "updated_at")}),
    )
    add_fieldsets = (
        (
            None,
            {
                "classes": ("wide",),
                "fields": (
                    "email",
                    "full_name",
                    "role",
                    "organization",
                    "password1",
                    "password2",
                    "is_staff",
                    "is_superuser",
                ),
            },
        ),
    )


@admin.register(OAuthIdentity)
class OAuthIdentityAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "provider", "provider_user_id", "email")
    search_fields = ("provider_user_id", "email")
    raw_id_fields = ("user",)

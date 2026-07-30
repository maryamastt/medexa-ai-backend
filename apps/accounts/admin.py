from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin

from apps.accounts.models import (
    Facility,
    IntegrationConnection,
    OAuthIdentity,
    Organization,
    OrganizationSettings,
    User,
)


@admin.register(User)
class UserAdmin(DjangoUserAdmin):
    ordering = ("email",)
    list_display = ("email", "full_name", "role", "organization", "is_active", "is_staff")
    search_fields = ("email", "full_name", "cognito_sub")
    fieldsets = (
        (None, {"fields": ("email", "password")}),
        (
            "Profile",
            {
                "fields": (
                    "full_name",
                    "role",
                    "organization",
                    "facility",
                    "cognito_sub",
                    "auth_provider",
                    "phone",
                )
            },
        ),
        ("Permissions", {"fields": ("is_active", "is_staff", "is_superuser", "groups", "user_permissions")}),
    )
    add_fieldsets = (
        (
            None,
            {
                "classes": ("wide",),
                "fields": ("email", "full_name", "password1", "password2", "role"),
            },
        ),
    )
    filter_horizontal = ("groups", "user_permissions")


admin.site.register(Organization)
admin.site.register(OrganizationSettings)
admin.site.register(Facility)
admin.site.register(OAuthIdentity)
admin.site.register(IntegrationConnection)

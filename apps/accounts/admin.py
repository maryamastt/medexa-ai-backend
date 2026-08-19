from django.contrib import admin

from apps.accounts.models import AppUser, Facility, LoginAudit, Role, Session, Tenant, UserRole


@admin.register(AppUser)
class AppUserAdmin(admin.ModelAdmin):
    """Read-mostly admin — Cognito is the IdP, there is no local password/login form."""

    ordering = ("email",)
    list_display = ("email", "display_name", "tenant", "status")
    list_filter = ("status", "mfa_enabled")
    search_fields = ("email", "display_name", "cognito_sub")
    fields = (
        "email",
        "display_name",
        "tenant",
        "cognito_sub",
        "status",
        "mfa_enabled",
        "last_login_at",
    )
    readonly_fields = ("last_login_at",)


admin.site.register(Tenant)
admin.site.register(Facility)
admin.site.register(Role)
admin.site.register(UserRole)
admin.site.register(Session)
admin.site.register(LoginAudit)

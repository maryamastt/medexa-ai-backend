"""Must run before any view/DRF-auth code touches the DB on this connection."""
from __future__ import annotations

from apps.common.tenancy import reset_tenant_context


class TenantContextMiddleware:
    """Resets the RLS tenant GUC at the top of every request.

    Pooled/reused DB connections (CONN_MAX_AGE) would otherwise carry the
    previous request's `app.tenant_id` forward; resetting to the null-tenant
    sentinel here closes that leak. `CognitoJWTAuthentication` overwrites it
    with the real tenant once it resolves the authenticated user.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        from django.conf import settings
        from apps.accounts.models import Tenant
        from apps.common.tenancy import reset_tenant_context, set_tenant_context

        if not getattr(settings, "AUTH_REQUIRED", True):
            # In dev/demo mode (AUTH_REQUIRED=False), default to the demo tenant
            # so Postgres RLS does not filter out seeded demo rows for anonymous requests.
            demo_tenant = (
                Tenant.objects.filter(slug__in=["medexa-demo", "recon-demo"]).first()
                or Tenant.objects.first()
            )
            if demo_tenant:
                set_tenant_context(demo_tenant.id)
            else:
                reset_tenant_context()
        else:
            reset_tenant_context()
        return self.get_response(request)

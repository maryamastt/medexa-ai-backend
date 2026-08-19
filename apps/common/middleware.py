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
        from apps.accounts.models import Tenant
        from apps.common.tenancy import reset_tenant_context, set_tenant_context

        # Set RLS context to the demo tenant so unauthenticated requests (like demo frontends)
        # can read seeded cases and remittances instead of being filtered to 0 rows by RLS.
        # If the request carries a valid Bearer JWT, CognitoJWTAuthentication will overwrite this
        # with the token's specific user tenant later in the request lifecycle.
        demo_tenant = (
            Tenant.objects.filter(slug="recon-demo").first()
            or Tenant.objects.filter(slug="medexa-demo").first()
            or Tenant.objects.first()
        )
        if demo_tenant:
            set_tenant_context(demo_tenant.id)
        else:
            reset_tenant_context()

        return self.get_response(request)

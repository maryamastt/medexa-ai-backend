from django.conf import settings
from rest_framework.permissions import SAFE_METHODS, BasePermission

from apps.common.tenancy import set_tenant_context


def auth_disabled() -> bool:
    return not getattr(settings, "AUTH_REQUIRED", False)


def current_request_user(request):
    """Return the authenticated user or the configured server-side mock user."""
    user = getattr(request, "user", None)
    if user and getattr(user, "is_authenticated", False):
        if getattr(user, "tenant_id", None):
            set_tenant_context(user.tenant_id)
        return user
    if not auth_disabled():
        return None

    from apps.accounts.models import AppUser, Tenant

    tenant = Tenant.objects.filter(slug=settings.MOCK_AUTH_TENANT_SLUG).first()
    if tenant is None:
        return None
    set_tenant_context(tenant.id)
    mock_user = AppUser.objects.filter(
        tenant=tenant,
        email__iexact=settings.MOCK_AUTH_USER_EMAIL,
    ).first()
    if mock_user is None:
        return None
    set_tenant_context(mock_user.tenant_id)
    request.user = mock_user
    return mock_user


class AuthenticationContextError(ValueError):
    def __init__(self, code: str, message: str, http_status: int):
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status


def authenticated_context(request):
    """Resolve the authenticated/mock principal and its server-owned tenant."""
    user = current_request_user(request)
    if user is None:
        raise AuthenticationContextError(
            "AUTHENTICATION_REQUIRED", "Authentication is required.", 401
        )
    if not getattr(user, "tenant_id", None):
        raise AuthenticationContextError(
            "TENANT_CONTEXT_REQUIRED",
            "The authenticated user has no tenant context.",
            403,
        )
    return user


class IsAuthenticatedIfAuthEnabled(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return bool(request.user and request.user.is_authenticated)


def _role(request) -> str | None:
    user = getattr(request, "user", None)
    if not user or not user.is_authenticated:
        return None
    return getattr(user, "role", None)


class IsAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) == "admin"


class IsClinicianOrAdmin(BasePermission):
    """Clinician role removed from schema — admin only (reviewer read ok via IsReviewerOrAdmin)."""

    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {"admin", "reviewer"}


class IsReviewerOrAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {"reviewer", "admin"}


class CanAccessVisits(BasePermission):
    """Authenticated tenant staff may use the clinical front door."""

    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {"reviewer", "admin"}


class CanOperateEligibility(BasePermission):
    """Eligibility is restricted to authenticated reviewer/admin roles."""

    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {"reviewer", "admin"}


class CanAuthorizeEmergencyBypass(CanOperateEligibility):
    """Emergency bypass uses the same explicit eligibility role boundary."""


class IsAuditorOrAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) == "admin"


class IsAdminOrReadOnly(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        if request.method in SAFE_METHODS:
            return request.user and request.user.is_authenticated
        return _role(request) == "admin"


class DenyClinicianWrite(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        if not request.user or not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS:
            return True
        return _role(request) == "admin"

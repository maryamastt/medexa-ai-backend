import logging

from django.conf import settings
from rest_framework.permissions import SAFE_METHODS, BasePermission

from apps.common.tenancy import set_tenant_context


logger = logging.getLogger(__name__)
_MOCK_AUTH_DIAGNOSTIC_ENVIRONMENTS = {"qa", "demo", "development", "test"}


def _log_mock_auth_diagnostic(
    *,
    request_authenticated: bool,
    tenant_found: bool = False,
    tenant_id=None,
    mock_user_found: bool = False,
    mock_user_id=None,
    exception_class: str | None = None,
) -> None:
    deployment_environment = getattr(settings, "DEPLOYMENT_ENVIRONMENT", "").lower()
    if deployment_environment not in _MOCK_AUTH_DIAGNOSTIC_ENVIRONMENTS:
        return
    suffix = f" exception_class={exception_class}" if exception_class else ""
    logger.info(
        "[medexa.auth.mock] AUTH_REQUIRED=%s tenant_slug=%s mock_email=%s "
        "request_authenticated=%s tenant_found=%s tenant_id=%s "
        "mock_user_found=%s mock_user_id=%s%s",
        getattr(settings, "AUTH_REQUIRED", False),
        getattr(settings, "MOCK_AUTH_TENANT_SLUG", None),
        getattr(settings, "MOCK_AUTH_USER_EMAIL", None),
        request_authenticated,
        tenant_found,
        tenant_id,
        mock_user_found,
        mock_user_id,
        suffix,
    )


def auth_disabled() -> bool:
    return not getattr(settings, "AUTH_REQUIRED", False)


def current_request_user(request):
    """Return the authenticated user or the configured server-side mock user."""
    user = getattr(request, "user", None)
    request_authenticated = bool(user and getattr(user, "is_authenticated", False))
    if request_authenticated:
        if getattr(user, "tenant_id", None):
            set_tenant_context(user.tenant_id)
        _log_mock_auth_diagnostic(
            request_authenticated=True,
            tenant_found=bool(getattr(user, "tenant_id", None)),
            tenant_id=getattr(user, "tenant_id", None),
        )
        return user
    if not auth_disabled():
        _log_mock_auth_diagnostic(request_authenticated=False)
        return None

    from apps.accounts.models import AppUser, Tenant

    tenant = None
    mock_user = None
    try:
        tenant = Tenant.objects.filter(slug=settings.MOCK_AUTH_TENANT_SLUG).first()
    except Exception as exc:
        _log_mock_auth_diagnostic(
            request_authenticated=False,
            exception_class=type(exc).__name__,
        )
        raise
    if tenant is None:
        _log_mock_auth_diagnostic(request_authenticated=False)
        return None
    try:
        set_tenant_context(tenant.id)
        mock_user = AppUser.objects.filter(
            tenant=tenant,
            email__iexact=settings.MOCK_AUTH_USER_EMAIL,
        ).first()
    except Exception as exc:
        _log_mock_auth_diagnostic(
            request_authenticated=False,
            tenant_found=True,
            tenant_id=tenant.id,
            exception_class=type(exc).__name__,
        )
        raise
    if mock_user is None:
        _log_mock_auth_diagnostic(
            request_authenticated=False,
            tenant_found=True,
            tenant_id=tenant.id,
        )
        return None
    try:
        set_tenant_context(mock_user.tenant_id)
    except Exception as exc:
        _log_mock_auth_diagnostic(
            request_authenticated=False,
            tenant_found=True,
            tenant_id=tenant.id,
            mock_user_found=True,
            mock_user_id=mock_user.id,
            exception_class=type(exc).__name__,
        )
        raise
    request.user = mock_user
    _log_mock_auth_diagnostic(
        request_authenticated=False,
        tenant_found=True,
        tenant_id=tenant.id,
        mock_user_found=True,
        mock_user_id=mock_user.id,
    )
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

from django.conf import settings
from rest_framework.permissions import SAFE_METHODS, BasePermission


def auth_disabled() -> bool:
    return not getattr(settings, "AUTH_REQUIRED", False)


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
        if request.method in SAFE_METHODS:
            return _role(request) in {"reviewer", "admin"}
        return _role(request) == "admin"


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

from django.conf import settings
from rest_framework.permissions import SAFE_METHODS, BasePermission

from apps.accounts.models import User


def auth_disabled() -> bool:
    return not getattr(settings, "AUTH_REQUIRED", False)


class IsAuthenticatedIfAuthEnabled(BasePermission):
    """Require login only when AUTH_REQUIRED is enabled."""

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
        return _role(request) == User.Role.ADMIN


class IsClinicianOrAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {User.Role.CLINICIAN, User.Role.ADMIN}


class IsReviewerOrAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {User.Role.REVIEWER, User.Role.ADMIN}


class IsAuditorOrAdmin(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        return _role(request) in {User.Role.AUDITOR, User.Role.ADMIN}


class IsAdminOrReadOnly(BasePermission):
    def has_permission(self, request, view):
        if auth_disabled():
            return True
        if request.method in SAFE_METHODS:
            return request.user and request.user.is_authenticated
        return _role(request) == User.Role.ADMIN


class DenyClinicianWrite(BasePermission):
    """Allow authenticated users to read; only admin may mutate."""

    def has_permission(self, request, view):
        if auth_disabled():
            return True
        if not request.user or not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS:
            return True
        return _role(request) == User.Role.ADMIN

"""Helpers for parent-scoped nested DRF viewsets (AppUser + UUID Case PKs)."""

from rest_framework.exceptions import NotFound


class NestedViewMixin:
    """
    Filter queryset by URL kwargs and inject parent FKs on create.

    Subclasses set:
      parent_lookups = {"claim_id": "case_id", ...}
    """

    parent_lookups: dict[str, str] = {}

    def get_parent_filters(self) -> dict:
        filters = {}
        for kwarg, field in self.parent_lookups.items():
            if kwarg in self.kwargs:
                filters[field] = self.kwargs[kwarg]
        return filters

    def get_queryset(self):
        qs = super().get_queryset()
        filters = self.get_parent_filters()
        if filters:
            qs = qs.filter(**filters)
        return qs

    def inject_parent_kwargs(self, serializer):
        extra = {}
        for kwarg, field in self.parent_lookups.items():
            if kwarg not in self.kwargs:
                continue
            if field.endswith("_id"):
                model_field = field[:-3]
                extra[model_field + "_id"] = self.kwargs[kwarg]
            else:
                extra[field] = self.kwargs[kwarg]
        return extra

    def perform_create(self, serializer):
        serializer.save(**self.inject_parent_kwargs(serializer))


def get_current_user(request):
    """Return authenticated AppUser (or None)."""
    if not request or not getattr(request, "user", None):
        return None
    if not request.user.is_authenticated:
        return None
    return request.user


# Back-compat alias used across views/services.
get_profile = get_current_user


def require_actor(request):
    """Return the authenticated AppUser, or refuse the operation.

    For actions the audit trail attributes to a person — posting a payment,
    writing off revenue, resolving a denial — there is no safe default. The
    reconciliation and denial views used to fall back to fabricating a shared
    `system@medexa.local` account, which recorded a human financial decision
    against a synthetic user belonging to whichever tenant created it first.
    """
    from django.conf import settings
    from apps.common.api import ApiError, ErrorCode

    actor = get_current_user(request)
    if actor is None:
        if not getattr(settings, "AUTH_REQUIRED", True):
            from apps.accounts.models import AppUser

            tenant_id = getattr(request, "tenant_id", None)
            actor = (
                AppUser.objects.filter(tenant_id=tenant_id).first()
                if tenant_id
                else AppUser.objects.first()
            )
            if actor is not None:
                return actor
        raise ApiError(
            ErrorCode.UNAUTHENTICATED,
            "This operation records who performed it and requires an authenticated user.",
        )
    return actor


def require_parent(model, pk, **filters):
    """Fetch parent by UUID/str PK or raise NotFound."""
    try:
        return model.objects.get(pk=pk, **filters)
    except (model.DoesNotExist, ValueError, TypeError) as exc:
        raise NotFound(f"{model.__name__} not found.") from exc

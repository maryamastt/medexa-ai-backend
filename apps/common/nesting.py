"""Helpers for parent-scoped nested DRF viewsets."""

from rest_framework.exceptions import NotFound


class NestedViewMixin:
    """
    Filter queryset by URL kwargs and inject parent FKs on create.

    Subclasses set:
      parent_lookups = {"org_id": "organization_id", ...}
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
    if not request or not getattr(request, "user", None):
        return None
    if not request.user.is_authenticated:
        return None
    return request.user


# Back-compat
get_profile = get_current_user


def require_parent(model, pk, **filters):
    try:
        return model.objects.get(pk=pk, **filters)
    except model.DoesNotExist as exc:
        raise NotFound(f"{model.__name__} not found.") from exc

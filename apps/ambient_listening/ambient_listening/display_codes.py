"""
Human-readable display codes (e.g. EN-1, SG-42) alongside primary keys.

Lookups accept display_code, integer PK, or UUID PK (ambient audio/transcripts).
"""

from __future__ import annotations

import re
import uuid

from django.core.exceptions import ValidationError
from django.db import models, transaction
from rest_framework import serializers

DISPLAY_CODE_RE = re.compile(r"^[A-Z]{2,3}-\d+$")


def is_display_code(value) -> bool:
    """True if value looks like a display code (e.g. EN-1, SG-42)."""
    if value is None:
        return False
    return bool(DISPLAY_CODE_RE.match(str(value)))


def resolve(model, value):
    """
    Return a model instance for display_code, integer PK, or UUID PK.
    Raises model.DoesNotExist if not found.
    """
    if value is None or value == "":
        raise model.DoesNotExist(f"{model.__name__} matching query does not exist.")
    if isinstance(value, model):
        return value
    text = str(value)
    if is_display_code(text):
        return model.objects.get(display_code=text)
    if text.isdigit():
        return model.objects.get(pk=int(text))
    try:
        uuid.UUID(text)
    except (ValueError, AttributeError, TypeError) as exc:
        raise model.DoesNotExist(
            f"{model.__name__} matching query does not exist."
        ) from exc
    return model.objects.get(pk=text)


def resolve_pk(model, value):
    """Return the primary key for a display_code / int / UUID reference."""
    return resolve(model, value).pk


def resolve_pks(model, values):
    """Resolve a list of references to primary keys."""
    if not values:
        return []
    return [resolve_pk(model, v) for v in values]


class FlexiblePrimaryKeyRelatedField(serializers.PrimaryKeyRelatedField):
    """Accepts UUID, int PK, or display_code on input; serializes PK on output."""

    def to_internal_value(self, data):
        if self.pk_field is not None:
            data = self.pk_field.to_internal_value(data)
        queryset = self.get_queryset()
        try:
            if isinstance(data, bool):
                raise TypeError
            return resolve(queryset.model, data)
        except (TypeError, ValueError, ValidationError, queryset.model.DoesNotExist):
            self.fail("does_not_exist", pk_value=data)


class DisplayCodedMixin(models.Model):
    """
    Abstract mixin: sequence_id + stored display_code.

    Subclasses must set DISPLAY_CODE_PREFIX (e.g. "EN", "SG").
    """

    DISPLAY_CODE_PREFIX = ""

    sequence_id = models.PositiveIntegerField(unique=True, editable=False, null=True)
    display_code = models.CharField(
        max_length=32, unique=True, db_index=True, editable=False, null=True
    )

    class Meta:
        abstract = True

    def save(self, *args, **kwargs):
        if self.sequence_id is None:
            if not self.DISPLAY_CODE_PREFIX:
                raise ValueError(f"{type(self).__name__} must set DISPLAY_CODE_PREFIX")
            self.sequence_id = allocate_sequence_id(self.DISPLAY_CODE_PREFIX)
        if not self.display_code and self.sequence_id is not None:
            self.display_code = f"{self.DISPLAY_CODE_PREFIX}-{self.sequence_id}"
        super().save(*args, **kwargs)


def allocate_sequence_id(prefix: str) -> int:
    """Return the next integer for this prefix (EN, AS, SG, ...)."""
    from apps.encounters.models import DisplayCodeCounter

    with transaction.atomic():
        counter, _ = DisplayCodeCounter.objects.select_for_update().get_or_create(
            prefix=prefix, defaults={"value": 0}
        )
        counter.value += 1
        counter.save(update_fields=["value"])
        return counter.value

"""Bind CodeableValue to dict_* (LLD §4.4). Unknown code = reject."""

from __future__ import annotations

from apps.canonical.constants import TERMINOLOGY_SYSTEMS

_SYSTEM_TO_MODEL = {
    "ICD-10-CM": "claims.DictIcd10cm",
    "CPT": "claims.DictCpt",
    "DDC": "claims.DictDdc",
    "IR-DRG": "claims.DictIrdrg",
    "DHA-DENIAL": "claims.DenialCode",
}


class MemoryTerminologyService:
    """Tests / no database. Slice B+ can use DjangoTerminologyService."""

    def __init__(self, known: dict[tuple[str, str], str] | None = None) -> None:
        self._known = known or {}

    def is_bound(self, system: str, code: str) -> bool:
        if system not in TERMINOLOGY_SYSTEMS:
            return False
        return (system, code) in self._known

    def display(self, system: str, code: str) -> str | None:
        return self._known.get((system, code))


class DjangoTerminologyService:
    """Looks up codes in LLD dict_* tables. Unknown → not bound."""

    def is_bound(self, system: str, code: str) -> bool:
        from django.apps import apps

        label = _SYSTEM_TO_MODEL.get(system)
        if label is None:
            return False
        model = apps.get_model(label)
        field_names = {f.name for f in model._meta.fields}
        qs = model.objects.filter(pk=code)
        if "active" in field_names:
            qs = qs.filter(active=True)
        return qs.exists()

    def display(self, system: str, code: str) -> str | None:
        from django.apps import apps

        label = _SYSTEM_TO_MODEL.get(system)
        if label is None:
            return None
        model = apps.get_model(label)
        row = model.objects.filter(pk=code).first()
        return getattr(row, "description", None) if row else None

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.utils.module_loading import import_string

from .base import PayerAdapter
from .edch import EdchPayerAdapter
from .mock_payer import MockPayerAdapter


def get_payer_adapter() -> PayerAdapter:
    provider = getattr(settings, "PAYER_PROVIDER", "mock").strip().lower()
    if provider == "mock":
        return MockPayerAdapter()
    if provider == "edch":
        return EdchPayerAdapter()
    path = getattr(settings, "PAYER_GATEWAY_CLASS", "").strip()
    if not path:
        raise ImproperlyConfigured("PAYER_GATEWAY_CLASS is required for a non-mock payer provider.")
    adapter = import_string(path)()
    if not isinstance(adapter, PayerAdapter):
        raise ImproperlyConfigured("Configured payer gateway does not implement PayerAdapter.")
    return adapter

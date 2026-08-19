from django.test import SimpleTestCase, override_settings

from apps.eligibility.adapters import EdchPayerAdapter, get_payer_adapter


class EdchPayerAdapterTests(SimpleTestCase):
    @override_settings(PAYER_PROVIDER="edch", PAYER_GATEWAY_CLASS="")
    def test_factory_selects_the_builtin_edch_boundary(self):
        self.assertIsInstance(get_payer_adapter(), EdchPayerAdapter)

    def test_edch_lookup_starts_pending_without_fabricating_payer_records(self):
        result = EdchPayerAdapter().lookup({}, "request-1", scenario="eligible")

        self.assertEqual(result.status, "PENDING")
        self.assertEqual(result.records, ())
        self.assertEqual(result.error_code, "EDCH_PENDING")

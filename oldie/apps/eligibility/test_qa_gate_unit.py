from types import SimpleNamespace

from django.test import SimpleTestCase, override_settings

from apps.common.checks import eligibility_deployment_checks
from apps.eligibility.visit_services import _scenario_allowed, qa_scenarios_enabled


def marked_visit(marker):
    return SimpleNamespace(
        coverage=SimpleNamespace(plan_name=f"MEDEXA-QA-SCENARIO-{marker}")
    )


@override_settings(
    DEPLOYMENT_ENVIRONMENT="test",
    PAYER_PROVIDER="mock",
    ELIGIBILITY_QA_MODE=True,
)
class EligibilityQaGateUnitTests(SimpleTestCase):
    def test_gate_requires_all_three_safe_settings(self):
        self.assertTrue(qa_scenarios_enabled())
        with self.settings(DEPLOYMENT_ENVIRONMENT="production"):
            self.assertFalse(qa_scenarios_enabled())
        with self.settings(PAYER_PROVIDER="edch"):
            self.assertFalse(qa_scenarios_enabled())
        with self.settings(ELIGIBILITY_QA_MODE=False):
            self.assertFalse(qa_scenarios_enabled())

    def test_seeded_marker_mapping_uses_mock_adapter_vocabulary(self):
        expected = {
            "ELIGIBLE": "eligible",
            "NOT-ELIGIBLE": "inactive_member",
            "AMBIGUOUS": "multiple_records",
            "PENDING": "timeout",
            "EMERGENCY-BYPASS": "timeout",
        }
        for marker, scenario in expected.items():
            with self.subTest(marker=marker):
                self.assertEqual(_scenario_allowed(None, marked_visit(marker)), scenario)

    def test_seed_marker_has_priority_over_internal_header_override(self):
        self.assertEqual(
            _scenario_allowed("eligible", marked_visit("NOT-ELIGIBLE")),
            "inactive_member",
        )

    def test_unknown_marker_and_unknown_override_fall_back_to_normal(self):
        self.assertEqual(_scenario_allowed(None, marked_visit("UNKNOWN")), "eligible")
        self.assertEqual(_scenario_allowed("invented", SimpleNamespace(coverage=None)), "eligible")

    def test_supported_internal_override_only_works_inside_safe_gate(self):
        visit = SimpleNamespace(coverage=None)
        self.assertEqual(_scenario_allowed("inactive_member", visit), "inactive_member")
        with self.settings(DEPLOYMENT_ENVIRONMENT="production"):
            self.assertEqual(_scenario_allowed("inactive_member", visit), "eligible")
        with self.settings(PAYER_PROVIDER="edch"):
            self.assertEqual(_scenario_allowed("inactive_member", visit), "eligible")
        with self.settings(ELIGIBILITY_QA_MODE=False):
            self.assertEqual(_scenario_allowed("inactive_member", visit), "eligible")

    @override_settings(
        DEPLOYMENT_ENVIRONMENT="development",
        PAYER_PROVIDER="mock",
        ELIGIBILITY_QA_MODE=False,
        ELIGIBILITY_ENABLE_MOCK_SCENARIOS=True,
    )
    def test_legacy_mock_scenario_flag_cannot_enable_qa_forcing(self):
        self.assertFalse(qa_scenarios_enabled())
        self.assertEqual(
            _scenario_allowed(None, marked_visit("NOT-ELIGIBLE")), "eligible"
        )

    @override_settings(
        DEPLOYMENT_ENVIRONMENT="production",
        AUTH_REQUIRED=True,
        ELIGIBILITY_QA_MODE=True,
        ELIGIBILITY_ENABLE_MOCK_SCENARIOS=False,
        PAYER_PROVIDER="mock",
        MODEL_PROVIDER="mock",
    )
    def test_production_configuration_check_rejects_qa_mode(self):
        errors = eligibility_deployment_checks(None)
        self.assertIn("medexa.E002", {error.id for error in errors})

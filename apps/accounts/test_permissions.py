from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from apps.accounts.permissions import CanAccessVisits, current_request_user


@override_settings(AUTH_REQUIRED=True)
class VisitPermissionTests(SimpleTestCase):
    def request(self, role, method="POST"):
        return SimpleNamespace(
            method=method,
            user=SimpleNamespace(is_authenticated=True, role=role),
        )

    def test_reviewer_can_create_a_visit(self):
        self.assertTrue(CanAccessVisits().has_permission(self.request("reviewer"), None))

    def test_unknown_role_cannot_create_a_visit(self):
        self.assertFalse(CanAccessVisits().has_permission(self.request("unknown"), None))


class MockAuthDiagnosticTests(SimpleTestCase):
    @override_settings(
        AUTH_REQUIRED=False,
        DEPLOYMENT_ENVIRONMENT="qa",
        MOCK_AUTH_TENANT_SLUG="eligibility-qa",
        MOCK_AUTH_USER_EMAIL="eligibility.qa@medexa.local",
    )
    @patch("apps.accounts.models.Tenant.objects.filter")
    def test_lookup_exception_logs_class_and_safe_context_then_reraises(self, tenant_filter):
        tenant_filter.side_effect = RuntimeError("sensitive database detail")
        request = SimpleNamespace(
            user=SimpleNamespace(is_authenticated=False),
            META={"HTTP_AUTHORIZATION": "Bearer secret-token"},
        )

        with self.assertLogs("apps.accounts.permissions", level="INFO") as captured:
            with self.assertRaises(RuntimeError):
                current_request_user(request)

        diagnostic = " ".join(captured.output)
        self.assertIn("[medexa.auth.mock]", diagnostic)
        self.assertIn("AUTH_REQUIRED=False", diagnostic)
        self.assertIn("tenant_slug=eligibility-qa", diagnostic)
        self.assertIn("mock_email=eligibility.qa@medexa.local", diagnostic)
        self.assertIn("request_authenticated=False", diagnostic)
        self.assertIn("tenant_found=False", diagnostic)
        self.assertIn("mock_user_found=False", diagnostic)
        self.assertIn("exception_class=RuntimeError", diagnostic)
        self.assertNotIn("sensitive database detail", diagnostic)
        self.assertNotIn("secret-token", diagnostic)

    @override_settings(
        AUTH_REQUIRED=True,
        DEPLOYMENT_ENVIRONMENT="production",
    )
    def test_production_does_not_emit_mock_auth_diagnostic(self):
        request = SimpleNamespace(user=SimpleNamespace(is_authenticated=False))

        with self.assertNoLogs("apps.accounts.permissions", level="INFO"):
            self.assertIsNone(current_request_user(request))

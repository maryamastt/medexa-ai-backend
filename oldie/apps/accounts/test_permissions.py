from types import SimpleNamespace

from django.test import SimpleTestCase, override_settings

from apps.accounts.permissions import CanAccessVisits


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

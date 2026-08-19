from io import StringIO

from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import AppUser, Facility, Tenant
from apps.common.tenancy import set_tenant_context


@override_settings(
    AUTH_REQUIRED=False,
    DEPLOYMENT_ENVIRONMENT="test",
    MOCK_AUTH_TENANT_SLUG="facility-mock",
    MOCK_AUTH_USER_EMAIL="facility.mock@medexa.local",
)
class MockFacilityApiTests(TestCase):
    url = "/api/facilities/"

    def setUp(self):
        self.tenant = Tenant.objects.create(name="Facility Mock", slug="facility-mock")
        set_tenant_context(self.tenant.id)
        self.mock_user = AppUser.objects.create_user(
            tenant=self.tenant,
            cognito_sub="mock:facility-mock",
            email="facility.mock@medexa.local",
            display_name="Facility Mock User",
        )
        self.active = Facility.objects.create(
            tenant=self.tenant, code="FAC-ACTIVE", name="Active Facility"
        )
        Facility.objects.create(
            tenant=self.tenant,
            code="FAC-INACTIVE",
            name="Inactive Facility",
            active=False,
        )
        self.other_tenant = Tenant.objects.create(name="Other", slug="facility-other")
        Facility.objects.create(
            tenant=self.other_tenant, code="FAC-OTHER", name="Other Facility"
        )
        set_tenant_context(self.tenant.id)
        self.client = APIClient()

    def test_mock_auth_lists_only_its_tenant_facilities(self):
        with self.assertLogs("apps.accounts.permissions", level="INFO") as captured:
            response = self.client.get(self.url)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            response.data,
            [
                {"id": "FAC-ACTIVE", "name": "Active Facility"},
                {"id": "FAC-INACTIVE", "name": "Inactive Facility"},
            ],
        )
        diagnostic = " ".join(captured.output)
        self.assertIn("[medexa.auth.mock]", diagnostic)
        self.assertIn("AUTH_REQUIRED=False", diagnostic)
        self.assertIn("tenant_slug=facility-mock", diagnostic)
        self.assertIn("mock_email=facility.mock@medexa.local", diagnostic)
        self.assertIn("request_authenticated=False", diagnostic)
        self.assertIn("tenant_found=True", diagnostic)
        self.assertIn(f"tenant_id={self.tenant.id}", diagnostic)
        self.assertIn("mock_user_found=True", diagnostic)
        self.assertIn(f"mock_user_id={self.mock_user.id}", diagnostic)

    def test_active_filter_excludes_inactive_facilities(self):
        response = self.client.get(self.url, {"active": "true"})

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, [{"id": "FAC-ACTIVE", "name": "Active Facility"}])

    def test_browser_tenant_override_is_ignored(self):
        response = self.client.get(
            self.url,
            {"active": "true", "tenantId": str(self.other_tenant.id)},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, [{"id": "FAC-ACTIVE", "name": "Active Facility"}])

    @override_settings(MOCK_AUTH_USER_EMAIL="missing@medexa.local")
    def test_missing_mock_principal_is_unauthenticated(self):
        response = self.client.get(self.url, {"active": "true"})

        self.assertEqual(response.status_code, 401, response.data)
        self.assertEqual(response.data["error"]["code"], "AUTHENTICATION_REQUIRED")


@override_settings(AUTH_REQUIRED=True)
class AuthenticatedFacilityApiTests(TestCase):
    def test_unauthenticated_request_returns_structured_401(self):
        response = APIClient().get("/api/facilities/", {"active": "true"})

        self.assertEqual(response.status_code, 401, response.data)
        self.assertEqual(
            response.data,
            {
                "error": {
                    "code": "AUTHENTICATION_REQUIRED",
                    "message": "Authentication is required.",
                }
            },
        )

    def test_authenticated_user_only_sees_own_tenant(self):
        tenant = Tenant.objects.create(name="Authenticated", slug="facility-auth")
        other = Tenant.objects.create(name="Other Auth", slug="facility-auth-other")
        user = AppUser.objects.create_user(
            tenant=tenant,
            cognito_sub="auth:facility-user",
            email="facility.auth@medexa.local",
            display_name="Facility Auth User",
        )
        Facility.objects.create(tenant=tenant, code="FAC-AUTH", name="Auth Facility")
        Facility.objects.create(tenant=other, code="FAC-HIDDEN", name="Hidden Facility")
        client = APIClient()
        client.force_authenticate(user)

        response = client.get("/api/facilities/", {"active": "true"})

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, [{"id": "FAC-AUTH", "name": "Auth Facility"}])


@override_settings(
    AUTH_REQUIRED=False,
    MOCK_AUTH_TENANT_SLUG="eligibility-qa",
    MOCK_AUTH_USER_EMAIL="eligibility.qa@medexa.local",
    DEPLOYMENT_ENVIRONMENT="test",
    PAYER_PROVIDER="mock",
    ELIGIBILITY_QA_MODE=True,
    MODEL_PROVIDER="mock",
)
class EligibilityQaFacilitySeedTests(TestCase):
    def test_seeded_qa_facility_is_returned_through_mock_auth(self):
        call_command("seed_eligibility_qa", stdout=StringIO())

        response = APIClient().get("/api/facilities/", {"active": "true"})

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            response.data,
            [{"id": "QA-FACILITY", "name": "Medexa QA Facility"}],
        )

    def test_seed_is_idempotent_and_ensures_active_qa_facility(self):
        call_command("seed_eligibility_qa", stdout=StringIO())
        call_command("seed_eligibility_qa", stdout=StringIO())

        facility = Facility.objects.get(
            tenant__slug="eligibility-qa", code="QA-FACILITY"
        )
        self.assertEqual(facility.name, "Medexa QA Facility")
        self.assertTrue(facility.active)
        self.assertEqual(
            Facility.objects.filter(
                tenant__slug="eligibility-qa", code="QA-FACILITY"
            ).count(),
            1,
        )

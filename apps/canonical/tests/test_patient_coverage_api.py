from __future__ import annotations

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import AppUser, Facility, Tenant
from apps.claims.models import Coverage, Patient, Payer
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import Visit


@override_settings(AUTH_REQUIRED=True)
class PatientCoverageCreateApiTests(TestCase):
    patient_url = "/api/patients/"
    patient_lookup_url = "/api/patients/lookup/"
    coverage_url = "/api/coverages/"

    def setUp(self):
        self.tenant = Tenant.objects.create(name="Canonical API", slug="canonical-api")
        self.other_tenant = Tenant.objects.create(name="Other", slug="canonical-other")
        set_tenant_context(self.tenant.id)
        self.user = AppUser.objects.create_user(
            email="frontdesk@example.test",
            display_name="Front Desk",
            tenant=self.tenant,
            cognito_sub="canonical-api-frontdesk",
        )
        self.payer = Payer.objects.create(
            payer_code="DAMAN-API",
            name="Daman API",
            active=True,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def patient_payload(self, **overrides):
        payload = {
            "emiratesId": "784-1990-1234567-1",
            "name": {"text": "Amina Al Mansoori"},
            "birthDate": "1990-01-15",
            "gender": "FEMALE",
        }
        payload.update(overrides)
        return payload

    def create_patient(self, **overrides):
        response = self.client.post(
            self.patient_url,
            self.patient_payload(**overrides),
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        return response

    def create_other_user(self):
        set_tenant_context(self.other_tenant.id)
        return AppUser.objects.create_user(
            email="other@example.test",
            display_name="Other User",
            tenant=self.other_tenant,
            cognito_sub="canonical-api-other",
        )

    def lookup_patient(self, emirates_id="784-1990-1234567-1"):
        return self.client.post(
            self.patient_lookup_url,
            {"type": "EMIRATES_ID", "value": emirates_id},
            format="json",
        )

    def test_authenticated_patient_creation_uses_authenticated_tenant(self):
        response = self.create_patient()

        patient = Patient.objects.get(pk=response.data["rowId"])
        self.assertEqual(patient.tenant_id, self.tenant.id)
        self.assertEqual(patient.get_full_name(), "Amina Al Mansoori")
        self.assertEqual(response["Cache-Control"], "no-store")

    def test_patient_creation_requires_authentication(self):
        self.client.force_authenticate(user=None)

        response = self.client.post(self.patient_url, self.patient_payload(), format="json")

        self.assertEqual(response.status_code, 401)
        self.assertEqual(Patient.objects.count(), 0)

    def test_browser_cannot_override_authenticated_tenant(self):
        response = self.client.post(
            self.patient_url,
            self.patient_payload(tenant=str(self.other_tenant.id)),
            format="json",
        )

        self.assertEqual(response.status_code, 403)
        self.assertEqual(Patient.objects.count(), 0)

    def test_duplicate_emirates_id_returns_existing_patient_conflict(self):
        first = self.create_patient()

        second = self.client.post(self.patient_url, self.patient_payload(), format="json")

        self.assertEqual(second.status_code, 409)
        self.assertEqual(second.data["error"]["code"], "PATIENT_ALREADY_EXISTS")
        self.assertEqual(second.data["existingPatient"]["rowId"], first.data["rowId"])
        self.assertEqual(Patient.objects.count(), 1)

    def test_authenticated_patient_lookup_needs_no_tenant_payload(self):
        patient = self.create_patient()

        response = self.lookup_patient()

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["rowId"], patient.data["rowId"])
        self.assertNotIn("tenant", response.data)

    def test_patient_lookup_is_scoped_to_authenticated_tenant(self):
        other_user = self.create_other_user()
        self.client.force_authenticate(other_user)
        self.create_patient(
            emiratesId="784-1991-7654321-2",
            name={"text": "Other Patient"},
        )
        self.client.force_authenticate(self.user)
        set_tenant_context(self.tenant.id)

        response = self.lookup_patient("784-1991-7654321-2")

        self.assertEqual(response.status_code, 404)

    def test_same_emirates_id_in_another_tenant_cannot_leak(self):
        own_patient = self.create_patient()
        other_user = self.create_other_user()
        self.client.force_authenticate(other_user)
        other_patient = self.create_patient(name={"text": "Other Tenant Patient"})
        self.client.force_authenticate(self.user)
        set_tenant_context(self.tenant.id)

        response = self.lookup_patient()

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["rowId"], own_patient.data["rowId"])
        self.assertNotEqual(response.data["rowId"], other_patient.data["rowId"])

    def test_patient_lookup_requires_authentication(self):
        self.client.force_authenticate(user=None)

        response = self.lookup_patient()

        self.assertEqual(response.status_code, 401)

    def test_patient_validation_rejects_bad_identity_and_demographics(self):
        bad_id = self.client.post(
            self.patient_url,
            self.patient_payload(emiratesId="not-an-emirates-id"),
            format="json",
        )
        bad_gender = self.client.post(
            self.patient_url,
            self.patient_payload(gender="UNSUPPORTED"),
            format="json",
        )

        self.assertEqual(bad_id.status_code, 422)
        self.assertEqual(bad_gender.status_code, 400)
        self.assertEqual(Patient.objects.count(), 0)

    def test_self_pay_creates_no_coverage(self):
        self.create_patient()

        self.assertEqual(Coverage.objects.count(), 0)

    def test_insured_coverage_is_linked_to_created_patient(self):
        patient_response = self.create_patient()

        response = self.client.post(
            self.coverage_url,
            {
                "patientId": patient_response.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MEMBER-1001"},
                "period": {"start": "2026-01-01", "end": "2026-12-31"},
                "planName": "Gold",
                "status": "active",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        coverage = Coverage.objects.get(pk=response.data["rowId"])
        self.assertEqual(str(coverage.patient_id), patient_response.data["rowId"])
        self.assertEqual(coverage.tenant_id, self.tenant.id)
        self.assertEqual(coverage.payer_id, self.payer.id)

    def test_coverage_lookup_needs_no_browser_tenant_parameter(self):
        patient_response = self.create_patient()
        coverage_response = self.client.post(
            self.coverage_url,
            {
                "patientId": patient_response.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MEMBER-LOOKUP"},
            },
            format="json",
        )
        self.assertEqual(coverage_response.status_code, 201, coverage_response.data)

        response = self.client.get(
            self.coverage_url,
            {"patientId": patient_response.data["rowId"]},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data["data"]), 1)
        self.assertEqual(
            response.data["data"][0]["rowId"], coverage_response.data["rowId"]
        )

    def test_coverage_lookup_cannot_access_another_tenants_patient(self):
        other_user = self.create_other_user()
        self.client.force_authenticate(other_user)
        other_patient = self.create_patient(
            emiratesId="784-1991-7654321-2",
            name={"text": "Other Patient"},
        )
        other_coverage = self.client.post(
            self.coverage_url,
            {
                "patientId": other_patient.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MEMBER-OTHER-LOOKUP"},
            },
            format="json",
        )
        self.assertEqual(other_coverage.status_code, 201, other_coverage.data)
        self.client.force_authenticate(self.user)
        set_tenant_context(self.tenant.id)

        response = self.client.get(
            self.coverage_url,
            {"patientId": other_patient.data["rowId"]},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"], [])

    def test_coverage_requires_payer(self):
        patient_response = self.create_patient()

        response = self.client.post(
            self.coverage_url,
            {
                "patientId": patient_response.data["rowId"],
                "member": {"value": "MEMBER-1001"},
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(Coverage.objects.count(), 0)

    def test_coverage_rejects_invalid_policy_date_range(self):
        patient_response = self.create_patient()

        response = self.client.post(
            self.coverage_url,
            {
                "patientId": patient_response.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MEMBER-1001"},
                "period": {"start": "2026-12-31", "end": "2026-01-01"},
            },
            format="json",
        )

        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.data["error"]["details"][0]["field"], "period.end")
        self.assertEqual(Coverage.objects.count(), 0)

    def test_coverage_cannot_link_another_tenants_patient(self):
        other_user = self.create_other_user()
        self.client.force_authenticate(other_user)
        other_patient = self.create_patient(
            emiratesId="784-1991-7654321-2",
            name={"text": "Other Patient"},
        )
        self.client.force_authenticate(self.user)
        set_tenant_context(self.tenant.id)

        response = self.client.post(
            self.coverage_url,
            {
                "patientId": other_patient.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MEMBER-OTHER"},
            },
            format="json",
        )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(Coverage.objects.count(), 0)


@override_settings(
    AUTH_REQUIRED=False,
    MOCK_AUTH_TENANT_SLUG="mock-auth-demo",
    MOCK_AUTH_USER_EMAIL="demo@medexa.com",
)
class MockAuthPatientCoverageApiTests(TestCase):
    patient_url = "/api/patients/"
    patient_lookup_url = "/api/patients/lookup/"
    coverage_url = "/api/coverages/"
    visits_url = "/api/v1/visits"

    def setUp(self):
        self.tenant = Tenant.objects.create(name="Mock Auth Demo", slug="mock-auth-demo")
        set_tenant_context(self.tenant.id)
        self.mock_user = AppUser.objects.create_user(
            email="demo@medexa.com",
            display_name="Demo User",
            tenant=self.tenant,
            cognito_sub="mock:demo@medexa.com",
        )
        Facility.objects.create(
            tenant=self.tenant, code="FAC-MOCK-1", name="Mock Auth Facility"
        )
        self.payer = Payer.objects.create(
            payer_code="MOCK-AUTH-PAYER",
            name="Mock Auth Payer",
            active=True,
        )
        self.client = APIClient()

    def patient_payload(self, emirates_id="784-1990-1234567-1"):
        return {
            "emiratesId": emirates_id,
            "name": {"text": "Mock Auth Patient"},
            "birthDate": "1990-01-15",
            "gender": "FEMALE",
        }

    def create_patient(self, emirates_id="784-1990-1234567-1"):
        response = self.client.post(
            self.patient_url,
            self.patient_payload(emirates_id),
            format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        return response

    def test_mock_auth_patient_create_and_lookup_need_no_tenant(self):
        created = self.create_patient()

        response = self.client.post(
            self.patient_lookup_url,
            {"type": "EMIRATES_ID", "value": "784-1990-1234567-1"},
            format="json",
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["rowId"], created.data["rowId"])
        patient = Patient.objects.get(pk=created.data["rowId"])
        self.assertEqual(patient.tenant_id, self.tenant.id)

    def test_mock_auth_coverage_create_and_lookup_need_no_tenant(self):
        patient = self.create_patient()
        created = self.client.post(
            self.coverage_url,
            {
                "patientId": patient.data["rowId"],
                "payer": {"code": self.payer.payer_code},
                "member": {"value": "MOCK-MEMBER-1"},
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)

        response = self.client.get(
            self.coverage_url,
            {"patientId": patient.data["rowId"]},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"][0]["rowId"], created.data["rowId"])
        coverage = Coverage.objects.get(pk=created.data["rowId"])
        self.assertEqual(coverage.tenant_id, self.tenant.id)

    def test_mock_auth_cannot_access_another_tenants_patient_or_coverage(self):
        other_tenant = Tenant.objects.create(name="Other Mock Tenant", slug="mock-other")
        set_tenant_context(other_tenant.id)
        other_patient = Patient(tenant=other_tenant, fhir_patient_id="Patient/mock-other")
        other_patient.set_emirates_id("784-1991-7654321-2")
        other_patient.set_full_name("Other Tenant Patient")
        other_patient.save()
        other_coverage = Coverage(
            tenant=other_tenant,
            patient=other_patient,
            payer=self.payer,
        )
        other_coverage.set_member_id("OTHER-MEMBER")
        other_coverage.save()

        patient_response = self.client.post(
            self.patient_lookup_url,
            {"type": "EMIRATES_ID", "value": "784-1991-7654321-2"},
            format="json",
        )
        coverage_response = self.client.get(
            self.coverage_url,
            {"patientId": str(other_patient.id)},
        )

        self.assertEqual(patient_response.status_code, 404)
        self.assertEqual(coverage_response.status_code, 200)
        self.assertEqual(coverage_response.data["data"], [])

    def test_mock_auth_rejects_browser_tenant_override(self):
        response = self.client.post(
            self.patient_url,
            {
                **self.patient_payload(),
                "tenantId": "00000000-0000-0000-0000-000000000001",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 403)
        self.assertEqual(Patient.objects.count(), 0)

    def test_mock_auth_visit_uses_server_user_and_tenant(self):
        self.create_patient()

        response = self.client.post(
            self.visits_url,
            {
                "emiratesId": "784-1990-1234567-1",
                "coverageId": None,
                "facilityId": "FAC-MOCK-1",
                "department": "Radiology",
                "visitType": "SCHEDULED",
                "serviceType": "72148",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        visit = Visit.objects.get(pk=response.data["id"])
        self.assertEqual(visit.tenant_id, self.tenant.id)
        self.assertEqual(visit.checked_in_by_id, self.mock_user.id)

    @override_settings(MOCK_AUTH_USER_EMAIL="missing@medexa.com")
    def test_missing_mock_principal_preserves_unauthenticated_response(self):
        lookup = self.client.post(
            self.patient_lookup_url,
            {"type": "EMIRATES_ID", "value": "784-1990-1234567-1"},
            format="json",
        )
        visit = self.client.post(
            self.visits_url,
            {
                "emiratesId": "784-1990-1234567-1",
                "coverageId": None,
                "facilityId": "FAC-MOCK-1",
                "department": "Radiology",
                "visitType": "SCHEDULED",
                "serviceType": "72148",
            },
            format="json",
        )

        self.assertEqual(lookup.status_code, 401)
        self.assertEqual(visit.status_code, 401)

"""
WP-32 — Patient type / profile / mapper / validator round-trip tests.
"""
from __future__ import annotations

import datetime as dt

from django.test import TestCase

from apps.accounts.models import Tenant
from apps.claims.models import Patient
from apps.common.enums import Gender
from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.patient_mapper import apply_fhir_to_patient, to_fhir
from apps.group_d.validation.validator import validate_resource


class PatientMapperRoundTripTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(name="Group D Test Tenant", slug="group-d-test")
        set_tenant_context(self.tenant.id)

    def _make_patient(self, **overrides) -> Patient:
        patient = Patient(
            tenant=self.tenant,
            mrn=overrides.pop("mrn", "MRN-GD-1"),
            date_of_birth=overrides.pop("date_of_birth", dt.date(1990, 5, 12)),
            gender=overrides.pop("gender", Gender.FEMALE),
            nationality=overrides.pop("nationality", "United Arab Emirates"),
            contact_email=overrides.pop("contact_email", "patient@example.com"),
            city=overrides.pop("city", "Dubai"),
            **overrides,
        )
        patient.set_emirates_id("784-1990-1234567-1")
        patient.set_full_name("Fatima Al Mazrouei")
        patient.set_passport_number("P1234567")
        patient.set_contact_phone("+971500000000")
        patient.save()
        return patient

    def test_to_fhir_produces_valid_resource(self):
        patient = self._make_patient()
        resource = to_fhir(patient)

        self.assertEqual(resource["resourceType"], "Patient")
        self.assertEqual(resource["gender"], "female")
        self.assertEqual(resource["birthDate"], "1990-05-12")
        self.assertEqual(resource["address"][0]["city"], "Dubai")
        self.assertEqual(resource["name"][0]["text"], "Fatima Al Mazrouei")

        systems = {i["system"]: i["value"] for i in resource["identifier"]}
        self.assertIn("https://fhir.medexa.ai/identifier/emirates-id", systems)
        self.assertEqual(systems["https://fhir.medexa.ai/identifier/emirates-id"], "784-1990-1234567-1")
        self.assertEqual(systems["https://fhir.medexa.ai/identifier/mrn"], "MRN-GD-1")
        self.assertEqual(systems["https://fhir.medexa.ai/identifier/passport"], "P1234567")

        result = validate_resource(resource, "Patient")
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_round_trip_db_to_fhir_to_db_preserves_fields(self):
        original = self._make_patient()
        resource = to_fhir(original)

        rebuilt = apply_fhir_to_patient(resource, tenant=self.tenant)

        self.assertEqual(rebuilt.get_emirates_id(), original.get_emirates_id())
        self.assertEqual(rebuilt.get_full_name(), original.get_full_name())
        self.assertEqual(rebuilt.get_passport_number(), original.get_passport_number())
        self.assertEqual(rebuilt.get_contact_phone(), original.get_contact_phone())
        self.assertEqual(rebuilt.mrn, original.mrn)
        self.assertEqual(rebuilt.gender, original.gender)
        self.assertEqual(rebuilt.date_of_birth, original.date_of_birth)
        self.assertEqual(rebuilt.city, original.city)
        self.assertEqual(rebuilt.nationality, original.nationality)
        self.assertEqual(str(rebuilt.contact_email), str(original.contact_email))
        self.assertEqual(rebuilt.fhir_patient_id, str(original.id))

    def test_round_trip_survives_a_second_pass(self):
        """DB -> FHIR -> DB -> FHIR should be a fixed point (idempotent).

        Rebuilds an unsaved in-memory Patient rather than persisting it: a
        second real row with the same Emirates ID would (correctly) violate
        `uniq_patient_tenant_emirates_id_hash` — that constraint is exactly
        why `apply_fhir_to_patient(..., existing=...)` exists for updates.
        """
        original = self._make_patient()
        first_resource = to_fhir(original)
        rebuilt = apply_fhir_to_patient(first_resource, tenant=self.tenant)

        second_resource = to_fhir(rebuilt)
        # id differs deliberately (fhir_patient_id pins identity across
        # regenerations) but every clinical field must match exactly.
        for field in ("gender", "birthDate", "name", "telecom", "address"):
            self.assertEqual(first_resource.get(field), second_resource.get(field))

    def test_missing_identifying_identifier_is_rejected(self):
        resource = to_fhir(self._make_patient())
        resource["identifier"] = [
            i for i in resource["identifier"]
            if i["system"] not in (
                "https://fhir.medexa.ai/identifier/emirates-id",
                "https://fhir.medexa.ai/identifier/mrn",
            )
        ]
        result = validate_resource(resource, "Patient")
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "pat-1" for e in result.errors))

    def test_invalid_gender_code_is_rejected(self):
        resource = to_fhir(self._make_patient())
        resource["gender"] = "not-a-real-code"
        result = validate_resource(resource, "Patient")
        self.assertFalse(result.valid)

    def test_duplicate_identifier_system_is_rejected(self):
        resource = to_fhir(self._make_patient())
        resource["identifier"].append(dict(resource["identifier"][0]))
        result = validate_resource(resource, "Patient")
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "pat-2" for e in result.errors))

    def test_unregistered_resource_type_fails_closed(self):
        result = validate_resource({"resourceType": "Bogus"}, "Bogus")
        self.assertFalse(result.valid)
        self.assertEqual(result.errors[0].code, "profile-not-registered")

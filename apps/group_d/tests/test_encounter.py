"""
WP-37 — Encounter type / profile / mapper / validator round-trip tests.
"""
from __future__ import annotations

from django.test import TestCase

from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.encounter_mapper import apply_fhir_to_encounter, to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.resolvers import make_orm_resolver
from apps.group_d.validation.validator import validate_resource
from apps.claims.models import Patient

RESOLVER = make_orm_resolver({"Patient": Patient})


class EncounterMapperRoundTripTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("encounter-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-ENC", "Encounter Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.encounter.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-ENC-1", emirates_id="784-1992-2222222-1", full_name="Salim Al Kaabi"
        )
        self.case, self.encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-ENC-1"
        )

    def test_to_fhir_produces_valid_resource(self):
        resource = to_fhir(self.encounter)

        self.assertEqual(resource["resourceType"], "Encounter")
        self.assertEqual(resource["class"]["code"], "AMB")
        self.assertEqual(resource["reasonCode"][0]["text"], "Sore throat and mild fever")
        self.assertIn("start", resource["period"])

        result = validate_resource(resource, "Encounter", reference_resolver=RESOLVER)
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_round_trip_db_to_fhir_to_db_preserves_fields(self):
        resource = to_fhir(self.encounter)
        rebuilt = apply_fhir_to_encounter(resource, tenant=self.tenant)

        self.assertEqual(rebuilt.patient_id, self.encounter.patient_id)
        self.assertEqual(rebuilt.facility_id, self.encounter.facility_id)
        self.assertEqual(rebuilt.clinician_id, self.encounter.clinician_id)
        self.assertEqual(rebuilt.encounter_type, self.encounter.encounter_type)
        self.assertEqual(rebuilt.case_id, self.encounter.case_id)
        self.assertEqual(rebuilt.get_presenting_complaint(), self.encounter.get_presenting_complaint())
        self.assertEqual(rebuilt.start_at.isoformat(), self.encounter.start_at.isoformat())
        self.assertEqual(rebuilt.fhir_encounter_id, str(self.encounter.id))

    def test_unresolvable_subject_reference_is_rejected(self):
        resource = to_fhir(self.encounter)
        resource["subject"]["reference"] = "Patient/00000000-0000-0000-0000-000000000000"
        result = validate_resource(resource, "Encounter", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

    def test_invalid_class_code_is_rejected(self):
        resource = to_fhir(self.encounter)
        resource["class"]["code"] = "NOT-A-REAL-CLASS"
        result = validate_resource(resource, "Encounter", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)

    def test_missing_subject_is_rejected(self):
        resource = to_fhir(self.encounter)
        del resource["subject"]
        result = validate_resource(resource, "Encounter", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)

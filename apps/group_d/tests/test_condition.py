"""
WP-37 — Condition type / profile / mapper / validator round-trip tests.
"""
from __future__ import annotations

from django.test import TestCase

from apps.claims.models import DictIcd10cm, Diagnosis, Patient
from apps.common.enums import DiagnosisType
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import Encounter
from apps.group_d.mappers.condition_mapper import apply_fhir_to_condition, to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.resolvers import make_orm_resolver
from apps.group_d.validation.validator import validate_resource

RESOLVER = make_orm_resolver({"Patient": Patient, "Encounter": Encounter})


class ConditionMapperRoundTripTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("condition-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-COND", "Condition Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.condition.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-COND-1", emirates_id="784-1993-3333333-1", full_name="Layla Al Hashimi"
        )
        self.case, self.encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-COND-1"
        )
        self.icd_code, _ = DictIcd10cm.objects.get_or_create(
            code="J02.9", defaults={"description": "Acute pharyngitis, unspecified"}
        )

    def _make_diagnosis(self, **overrides) -> Diagnosis:
        diagnosis = Diagnosis.objects.create(
            tenant=self.tenant,
            case=self.case,
            encounter=overrides.pop("encounter", self.encounter),
            code=self.icd_code,
            description=overrides.pop("description", "Acute pharyngitis, unspecified"),
            type=overrides.pop("type", DiagnosisType.PRINCIPAL),
            is_primary=overrides.pop("is_primary", True),
            ordinal=overrides.pop("ordinal", 1),
            **overrides,
        )
        return diagnosis

    def test_to_fhir_produces_valid_resource(self):
        diagnosis = self._make_diagnosis()
        resource = to_fhir(diagnosis)

        self.assertEqual(resource["resourceType"], "Condition")
        self.assertEqual(resource["code"]["coding"][0]["code"], "J02.9")
        self.assertEqual(resource["category"][0]["coding"][0]["code"], "encounter-diagnosis")
        self.assertIsNotNone(resource.get("encounter"))

        result = validate_resource(resource, "Condition", reference_resolver=RESOLVER)
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_round_trip_db_to_fhir_to_db_preserves_fields(self):
        original = self._make_diagnosis()
        resource = to_fhir(original)
        rebuilt = apply_fhir_to_condition(resource, tenant=self.tenant, case=self.case)

        self.assertEqual(rebuilt.code_id, original.code_id)
        self.assertEqual(rebuilt.description, original.description)
        self.assertEqual(rebuilt.type, original.type)
        self.assertEqual(rebuilt.is_primary, original.is_primary)
        self.assertEqual(rebuilt.ordinal, original.ordinal)
        self.assertEqual(rebuilt.encounter_id, original.encounter_id)

    def test_missing_icd10_coding_is_rejected(self):
        resource = to_fhir(self._make_diagnosis())
        resource["code"]["coding"] = []
        result = validate_resource(resource, "Condition", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "cond-1" for e in result.errors))

    def test_missing_category_is_rejected(self):
        resource = to_fhir(self._make_diagnosis())
        resource["category"] = []
        result = validate_resource(resource, "Condition", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "cond-2" for e in result.errors))

    def test_unresolvable_encounter_reference_is_rejected(self):
        resource = to_fhir(self._make_diagnosis())
        resource["encounter"]["reference"] = "Encounter/00000000-0000-0000-0000-000000000000"
        result = validate_resource(resource, "Condition", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

"""
WP-37 — Procedure type / profile / mapper / validator round-trip tests.
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase

from apps.claims.models import DictCpt, Patient, ServiceLine
from apps.common.enums import DecisionStatus
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import Encounter
from apps.group_d.mappers.procedure_mapper import apply_fhir_to_procedure, to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.resolvers import make_orm_resolver
from apps.group_d.validation.validator import validate_resource

RESOLVER = make_orm_resolver({"Patient": Patient, "Encounter": Encounter})


class ProcedureMapperRoundTripTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("procedure-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-PROC", "Procedure Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.procedure.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-PROC-1", emirates_id="784-1994-4444444-1", full_name="Mariam Al Zaabi"
        )
        self.case, self.encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PROC-1"
        )
        self.cpt_code, _ = DictCpt.objects.get_or_create(
            code="99213-GD", defaults={"description": "Office visit, established patient"}
        )

    def _make_service_line(self, **overrides) -> ServiceLine:
        service_line = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=self.cpt_code,
            description=overrides.pop("description", "Office visit, established patient"),
            quantity=overrides.pop("quantity", Decimal("1.00")),
            modifier=overrides.pop("modifier", "25"),
            net_aed=overrides.pop("net_aed", Decimal("150.00")),
            clinician_id=overrides.pop("clinician_id", "DR-GD-1"),
            auth_required=overrides.pop("auth_required", False),
            auth_decision=overrides.pop("auth_decision", DecisionStatus.APPROVED),
            doc_ready=overrides.pop("doc_ready", True),
            requested_amount_aed=overrides.pop("requested_amount_aed", Decimal("150.00")),
            approved_amount_aed=overrides.pop("approved_amount_aed", Decimal("150.00")),
            prior_authorization_id=overrides.pop("prior_authorization_id", "PA-GD-1"),
            **overrides,
        )
        return service_line

    def test_to_fhir_produces_valid_resource(self):
        service_line = self._make_service_line()
        resource = to_fhir(service_line)

        self.assertEqual(resource["resourceType"], "Procedure")
        self.assertEqual(resource["code"]["coding"][0]["code"], "99213-GD")
        self.assertEqual(resource["status"], "completed")
        self.assertIsNotNone(resource.get("encounter"))

        systems = {i["system"]: i["value"] for i in resource["identifier"]}
        self.assertEqual(
            systems["https://fhir.medexa.ai/identifier/prior-authorization-id"], "PA-GD-1"
        )

        result = validate_resource(resource, "Procedure", reference_resolver=RESOLVER)
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_round_trip_db_to_fhir_to_db_preserves_fields(self):
        original = self._make_service_line()
        resource = to_fhir(original)
        rebuilt = apply_fhir_to_procedure(resource, tenant=self.tenant, case=self.case)

        self.assertEqual(rebuilt.code_id, original.code_id)
        self.assertEqual(rebuilt.code_system, original.code_system)
        self.assertEqual(rebuilt.description, original.description)
        self.assertEqual(Decimal(str(rebuilt.quantity)), original.quantity)
        self.assertEqual(rebuilt.modifier, original.modifier)
        self.assertEqual(Decimal(str(rebuilt.net_aed)), original.net_aed)
        self.assertEqual(Decimal(str(rebuilt.requested_amount_aed)), original.requested_amount_aed)
        self.assertEqual(Decimal(str(rebuilt.approved_amount_aed)), original.approved_amount_aed)
        self.assertEqual(rebuilt.clinician_id, original.clinician_id)
        self.assertEqual(rebuilt.auth_required, original.auth_required)
        self.assertEqual(rebuilt.auth_decision, original.auth_decision)
        self.assertEqual(rebuilt.doc_ready, original.doc_ready)
        self.assertEqual(rebuilt.prior_authorization_id, original.prior_authorization_id)

    def test_missing_code_coding_is_rejected(self):
        resource = to_fhir(self._make_service_line())
        resource["code"]["coding"] = []
        result = validate_resource(resource, "Procedure", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "proc-1" for e in result.errors))

    def test_unresolvable_subject_reference_is_rejected(self):
        resource = to_fhir(self._make_service_line())
        resource["subject"]["reference"] = "Patient/00000000-0000-0000-0000-000000000000"
        result = validate_resource(resource, "Procedure", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

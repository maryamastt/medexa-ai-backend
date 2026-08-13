"""
WP-35 — Claim (composite) type / profile / mapper / validator tests.

Claim is read-only (`to_fhir` only, see mappers/claim_mapper.py), so there
is no round-trip-back-to-DB test here — only assembly correctness and
validation, mirroring how the mapper itself is scoped.
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase

from apps.claims.models import (
    ActivityObservation,
    DictCpt,
    DictIcd10cm,
    Diagnosis,
    Patient,
    RefObservationCode,
    ServiceLine,
)
from apps.common.enums import DecisionStatus, DiagnosisType
from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.claim_mapper import to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.resolvers import make_orm_resolver
from apps.group_d.validation.validator import validate_resource

RESOLVER = make_orm_resolver({"Patient": Patient})


class ClaimMapperTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("claim-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-CLAIM", "Claim Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.claim.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-CLAIM-1", emirates_id="784-1995-5555555-1", full_name="Fatima Al Suwaidi"
        )
        self.case, self.encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-CLAIM-1"
        )
        icd_code, _ = DictIcd10cm.objects.get_or_create(
            code="J02.9-CLAIM", defaults={"description": "Acute pharyngitis, unspecified"}
        )
        self.diagnosis = Diagnosis.objects.create(
            tenant=self.tenant,
            case=self.case,
            encounter=self.encounter,
            code=icd_code,
            description="Acute pharyngitis, unspecified",
            type=DiagnosisType.PRINCIPAL,
            is_primary=True,
            ordinal=1,
        )
        cpt_code, _ = DictCpt.objects.get_or_create(
            code="99213-CLAIM", defaults={"description": "Office visit, established patient"}
        )
        self.service_line = ServiceLine.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=cpt_code,
            description="Office visit, established patient",
            quantity=Decimal("1.00"),
            net_aed=Decimal("150.00"),
            clinician_id="DR-GD-1",
            auth_decision=DecisionStatus.APPROVED,
            requested_amount_aed=Decimal("150.00"),
            approved_amount_aed=Decimal("150.00"),
        )
        obs_code, _ = RefObservationCode.objects.get_or_create(
            code="TEMP-CLAIM", defaults={"description": "Body temperature", "value_type": "quantity"}
        )
        ActivityObservation.objects.create(
            tenant=self.tenant,
            service_line=self.service_line,
            obs_type="vital-sign",
            code=obs_code,
            value="37.8",
            value_type="quantity",
        )

    def test_to_fhir_assembles_a_valid_claim(self):
        resource = to_fhir(self.case)

        self.assertEqual(resource["resourceType"], "Claim")
        self.assertEqual(resource["use"], "claim")
        self.assertEqual(len(resource["diagnosis"]), 1)
        self.assertEqual(resource["diagnosis"][0]["type"][0]["coding"][0]["code"], "principal")
        self.assertEqual(len(resource["item"]), 1)
        self.assertEqual(resource["item"][0]["net"]["value"], 150.0)
        self.assertEqual(resource["total"]["value"], 150.0)
        self.assertEqual(len(resource["insurance"]), 1)
        self.assertTrue(resource["insurance"][0]["focal"])
        self.assertEqual(len(resource["supportingInfo"]), 1)
        self.assertEqual(resource["item"][0]["informationSequence"], [1])

        result = validate_resource(resource, "Claim", reference_resolver=RESOLVER)
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_secondary_diagnosis_is_left_untyped(self):
        icd_code, _ = DictIcd10cm.objects.get_or_create(
            code="R05-CLAIM", defaults={"description": "Cough"}
        )
        Diagnosis.objects.create(
            tenant=self.tenant,
            case=self.case,
            code=icd_code,
            description="Cough",
            type=DiagnosisType.SECONDARY,
            is_primary=False,
            ordinal=2,
        )
        resource = to_fhir(self.case)
        secondary = next(d for d in resource["diagnosis"] if d["sequence"] == 2)
        self.assertEqual(secondary.get("type", []), [])

    def test_missing_diagnosis_is_rejected(self):
        self.diagnosis.delete()
        resource = to_fhir(self.case)
        result = validate_resource(resource, "Claim", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "claim-2" for e in result.errors))

    def test_missing_item_is_rejected(self):
        self.service_line.delete()
        resource = to_fhir(self.case)
        result = validate_resource(resource, "Claim", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "claim-3" for e in result.errors))

    def test_non_focal_insurance_is_rejected(self):
        resource = to_fhir(self.case)
        resource["insurance"][0]["focal"] = False
        result = validate_resource(resource, "Claim", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "claim-1" for e in result.errors))

    def test_unresolvable_patient_reference_is_rejected(self):
        resource = to_fhir(self.case)
        resource["patient"]["reference"] = "Patient/00000000-0000-0000-0000-000000000000"
        result = validate_resource(resource, "Claim", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

"""
Tests for Encounter Attestation API & Services.
Validates clinician confirm / edit / reject workflows, clinical validation rules,
ConsultationNote signing, and Diagnosis / ServiceOrder persistence.
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from apps.accounts.models import AppUser, Tenant
from apps.claims.models import Case, Coverage, DictCpt, DictIcd10cm, Diagnosis, Patient, Payer
from apps.common.enums import (
    CaseStatus,
    DiagnosisType,
    EligibilityOutcome,
    NoteStatus,
    OrderReleaseState,
    RiskLevel,
    VisitType,
    WorkflowStep,
)
from apps.common.tenancy import set_tenant_context
from apps.encounters.models import ConsultationNote, Encounter, ServiceOrder, Visit
from apps.encounters import services as encounter_services


def make_tenant(slug: str = "enc-attest-tenant") -> Tenant:
    return Tenant.objects.create(
        name=f"Encounter Attestation {slug}",
        slug=slug,
        facility_license="DHA-F-0098765",
    )


def make_patient(tenant: Tenant, mrn: str = "MRN-ENC-101") -> Patient:
    patient = Patient(tenant=tenant, mrn=mrn)
    patient.set_emirates_id("784-1990-1234567-1")
    patient.set_full_name("Hassan Al Marzooqi")
    patient.save()
    return patient


def make_encounter_setup(tenant: Tenant, patient: Patient) -> tuple[Encounter, Visit, ConsultationNote, AppUser]:
    clinician = AppUser.objects.create_user(
        email="dr.hassan@medexa.local",
        display_name="Dr. Hassan",
        tenant=tenant,
        cognito_sub="sub-dr-hassan",
    )
    visit = Visit.objects.create(
        tenant=tenant,
        patient=patient,
        facility_id="FAC-DXB-1",
        department="Cardiology",
        visit_type=VisitType.WALK_IN,
        checked_in_at=timezone.now(),
        checked_in_by=clinician,
        eligibility_state=EligibilityOutcome.ELIGIBLE,
    )
    encounter = Encounter.objects.create(
        tenant=tenant,
        patient=patient,
        visit=visit,
        facility_id="FAC-DXB-1",
        clinician_id="DR-HASSAN-01",
        encounter_type="Outpatient",
        start_at=timezone.now(),
    )
    encounter.set_presenting_complaint("Chest tightness and palpitation")
    encounter.save()

    note = ConsultationNote.objects.create(
        tenant=tenant,
        visit=visit,
        encounter=encounter,
        note_kind="consultation",
        status=NoteStatus.DRAFT,
    )
    return encounter, visit, note, clinician


class EncounterAttestationServiceTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("test-service")
        set_tenant_context(self.tenant.id)
        self.patient = make_patient(self.tenant, "MRN-SERV-1")
        self.encounter, self.visit, self.note, self.clinician = make_encounter_setup(self.tenant, self.patient)

    def test_attest_codes_happy_path(self):
        items = [
            {
                "code_system": "ICD10",
                "code": "I20.9",
                "description": "Angina pectoris, unspecified",
                "status": "accepted",
            },
            {
                "code_system": "CPT",
                "code": "93000",
                "description": "Electrocardiogram, routine ECG with at least 12 leads",
                "status": "accepted",
            },
            {
                "code_system": "CPT",
                "code": "99214",
                "description": "Office or other outpatient visit, 30-39 minutes",
                "status": "modified",
            },
            {
                "code_system": "CPT",
                "code": "97110",
                "description": "Therapeutic exercises",
                "status": "rejected",
            },
        ]

        result = encounter_services.attest_codes(
            self.encounter,
            items,
            request=None,
            generate_claim=True,
        )

        self.assertEqual(result["encounter_status"], "attested")
        self.assertEqual(result["note_status"], NoteStatus.SIGNED)
        self.assertEqual(result["attested_count"], 3)  # 1 ICD10 + 2 CPTs (accepted + modified)

        # Verify Diagnoses in DB
        diagnoses = Diagnosis.objects.filter(encounter=self.encounter)
        self.assertEqual(diagnoses.count(), 1)
        self.assertEqual(diagnoses.first().code.code, "I20.9")
        self.assertTrue(diagnoses.first().is_primary)

        # Verify ServiceOrders in DB
        orders = ServiceOrder.objects.filter(encounter=self.encounter)
        self.assertEqual(orders.count(), 2)
        order_codes = set(orders.values_list("code__code", flat=True))
        self.assertIn("93000", order_codes)
        self.assertIn("99214", order_codes)
        self.assertNotIn("97110", order_codes)

        # Verify Note is Signed
        self.note.refresh_from_db()
        self.assertEqual(self.note.status, NoteStatus.SIGNED)
        self.assertIsNotNone(self.note.signed_at)

    def test_attest_codes_requires_diagnosis_and_procedure(self):
        # Diagnosis only -> should fail
        with self.assertRaises(ValueError) as ctx:
            encounter_services.attest_codes(
                self.encounter,
                [{"code_system": "ICD10", "code": "I20.9", "status": "accepted"}],
            )
        self.assertIn("procedure", str(ctx.exception).lower())

        # Procedure only -> should fail
        with self.assertRaises(ValueError) as ctx:
            encounter_services.attest_codes(
                self.encounter,
                [{"code_system": "CPT", "code": "93000", "status": "accepted"}],
            )
        self.assertIn("diagnosis", str(ctx.exception).lower())

    def test_attest_codes_rejects_when_all_rejected(self):
        items = [
            {"code_system": "ICD10", "code": "I20.9", "status": "rejected"},
            {"code_system": "CPT", "code": "93000", "status": "rejected"},
        ]
        with self.assertRaises(ValueError) as ctx:
            encounter_services.attest_codes(self.encounter, items)
        self.assertIn("required", str(ctx.exception).lower())


class EncounterAttestationAPITests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("test-api")
        set_tenant_context(self.tenant.id)
        self.patient = make_patient(self.tenant, "MRN-API-1")
        self.encounter, self.visit, self.note, self.clinician = make_encounter_setup(self.tenant, self.patient)
        self.client = APIClient()

    def test_post_attestation_endpoint(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        payload = {
            "items": [
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "status": "accepted",
                },
                {
                    "code_system": "CPT",
                    "code": "97110",
                    "description": "Therapeutic exercises",
                    "status": "accepted",
                },
            ],
            "generate_claim": True,
            "fire_eligibility": True,
        }

        response = self.client.post(url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data["encounter_status"], "attested")
        self.assertEqual(response.data["attested_count"], 2)

        # Check DB records
        self.assertEqual(Diagnosis.objects.filter(encounter=self.encounter).count(), 1)
        self.assertEqual(ServiceOrder.objects.filter(encounter=self.encounter).count(), 1)

    def test_post_attest_alias_endpoint(self):
        url = f"/api/encounters/{self.encounter.id}/attest/"
        payload = {
            "items": [
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "status": "accepted",
                },
                {
                    "code_system": "CPT",
                    "code": "97110",
                    "description": "Therapeutic exercises",
                    "status": "accepted",
                },
            ],
            "generate_claim": False,
        }

        response = self.client.post(url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data["encounter_status"], "attested")

    def test_post_attestation_validation_error(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        payload = {
            "items": [
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "status": "accepted",
                },
            ]
        }

        response = self.client.post(url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("detail", response.data)

from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from apps.accounts.models import Facility, Organization
from apps.claims.models import Claim, Coverage, Patient, Payer
from apps.claims.services.assembly import claim_assembly_service
from apps.encounters import services as encounter_services
from apps.encounters.models import AttestedCode, Encounter, ProposedCode
from apps.encounters.serializers import ProposeCodesRequestSerializer

User = get_user_model()


class EncounterProposeCodesTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test Org", emirate="dubai")
        self.fac = Facility.objects.create(organization=self.org, name="Main", code="M")
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="MRN-ENC-1",
            first_name="Fatima",
            last_name="Al Mansouri",
            emirates_id="784-1988-1234567-1",
        )
        Coverage.objects.create(
            patient=self.patient, payer=self.payer, member_id="M1", status="active"
        )
        self.user = User.objects.create_user(
            email="enc-clinician@test.com", full_name="Clinician", password="x"
        )
        self.encounter = Encounter.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            clinician=self.user,
            encounter_date=timezone.now(),
            status=Encounter.Status.TRANSCRIBED,
            transcript="Patient: Left shoulder pain for three months.",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _payload(self, **overrides):
        data = {
            "codes": [
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "evidence_text": "Left shoulder pain for three months.",
                    "confidence": 0.92,
                },
                {
                    "code_system": "CPT",
                    "code": "97110",
                    "description": "Therapeutic exercises",
                    "evidence_text": "We'll start therapeutic exercises.",
                    "confidence": 0.88,
                },
            ],
            "replace": False,
        }
        data.update(overrides)
        return data

    def test_propose_codes_request_serializer_validates_payload(self):
        ser = ProposeCodesRequestSerializer(data=self._payload())
        self.assertTrue(ser.is_valid(), ser.errors)
        self.assertEqual(len(ser.validated_data["codes"]), 2)
        self.assertFalse(ser.validated_data["replace"])
        self.assertEqual(
            ser.validated_data["codes"][0]["status"], ProposedCode.Status.PROPOSED
        )

    def test_propose_codes_request_rejects_empty_codes(self):
        ser = ProposeCodesRequestSerializer(data={"codes": [], "replace": False})
        self.assertFalse(ser.is_valid())
        self.assertIn("codes", ser.errors)

    def test_propose_codes_endpoint_persists_structured_list_with_default_status(self):
        url = f"/api/encounters/{self.encounter.id}/propose-codes/"
        response = self.client.post(url, self._payload(), format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], Encounter.Status.CODES_PROPOSED)
        self.assertEqual(len(response.data["proposed_codes"]), 2)

        codes = list(self.encounter.proposed_codes.order_by("id"))
        self.assertEqual(len(codes), 2)
        self.assertEqual(codes[0].code, "M25.512")
        self.assertEqual(codes[0].evidence_text, "Left shoulder pain for three months.")
        self.assertEqual(codes[0].confidence, 0.92)
        self.assertEqual(codes[0].status, ProposedCode.Status.PROPOSED)
        self.assertEqual(codes[1].code, "97110")
        self.assertEqual(codes[1].status, ProposedCode.Status.PROPOSED)

        self.encounter.refresh_from_db()
        self.assertEqual(self.encounter.status, Encounter.Status.CODES_PROPOSED)

    def test_propose_codes_appends_by_default(self):
        encounter_services.propose_codes(
            self.encounter,
            codes=[
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "evidence_text": "shoulder pain",
                    "confidence": 0.9,
                }
            ],
        )
        encounter_services.propose_codes(
            self.encounter,
            codes=[
                {
                    "code_system": "CPT",
                    "code": "97110",
                    "description": "Therapeutic exercises",
                    "evidence_text": "PT",
                    "confidence": 0.8,
                }
            ],
            replace=False,
        )
        self.assertEqual(self.encounter.proposed_codes.count(), 2)
        self.assertTrue(
            self.encounter.proposed_codes.filter(code="M25.512").exists()
        )
        self.assertTrue(self.encounter.proposed_codes.filter(code="97110").exists())

    def test_propose_codes_replace_only_deletes_proposed_rows(self):
        kept_confirmed = ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.ICD10,
            code="M54.5",
            description="Low back pain",
            evidence_text="chronic LBP",
            confidence=0.7,
            status=ProposedCode.Status.CONFIRMED,
        )
        kept_rejected = ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.CPT,
            code="99213",
            description="Office visit",
            evidence_text="routine visit",
            confidence=0.5,
            status=ProposedCode.Status.REJECTED,
        )
        ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.ICD10,
            code="M25.511",
            description="Pain in right shoulder",
            evidence_text="right shoulder",
            confidence=0.6,
            status=ProposedCode.Status.PROPOSED,
        )

        encounter_services.propose_codes(
            self.encounter,
            codes=[
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "evidence_text": "left shoulder",
                    "confidence": 0.95,
                }
            ],
            replace=True,
        )

        codes = {c.code: c for c in self.encounter.proposed_codes.all()}
        self.assertIn("M25.512", codes)
        self.assertEqual(codes["M25.512"].status, ProposedCode.Status.PROPOSED)
        self.assertIn(kept_confirmed.code, codes)
        self.assertEqual(codes[kept_confirmed.code].status, ProposedCode.Status.CONFIRMED)
        self.assertIn(kept_rejected.code, codes)
        self.assertEqual(codes[kept_rejected.code].status, ProposedCode.Status.REJECTED)
        self.assertNotIn("M25.511", codes)
        self.assertEqual(self.encounter.proposed_codes.count(), 3)


class EncounterAttestStatusSyncTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test Org", emirate="dubai")
        self.fac = Facility.objects.create(organization=self.org, name="Main", code="M")
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="MRN-ENC-2",
            first_name="Omar",
            last_name="Hassan",
            emirates_id="784-1990-7654321-1",
        )
        Coverage.objects.create(
            patient=self.patient, payer=self.payer, member_id="M2", status="active"
        )
        self.user = User.objects.create_user(
            email="attest-clinician@test.com", full_name="Clinician", password="x"
        )
        self.encounter = Encounter.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            clinician=self.user,
            encounter_date=timezone.now(),
            status=Encounter.Status.CODES_PROPOSED,
            transcript="shoulder pain",
        )
        self.pc_accept = ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.ICD10,
            code="M25.512",
            description="Pain in left shoulder",
            evidence_text="left shoulder pain",
            confidence=0.92,
            status=ProposedCode.Status.PROPOSED,
        )
        self.pc_cpt = ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.CPT,
            code="97110",
            description="Therapeutic exercises",
            evidence_text="start PT",
            confidence=0.88,
            status=ProposedCode.Status.PROPOSED,
        )
        self.pc_reject = ProposedCode.objects.create(
            encounter=self.encounter,
            code_system=ProposedCode.CodeSystem.CPT,
            code="99213",
            description="Office visit",
            evidence_text="brief visit mention",
            confidence=0.4,
            status=ProposedCode.Status.PROPOSED,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_attest_codes_syncs_proposal_status(self):
        attested = encounter_services.attest_codes(
            self.encounter,
            items=[
                {
                    "proposed_code_id": self.pc_accept.id,
                    "status": AttestedCode.Status.ACCEPTED,
                },
                {
                    "proposed_code_id": self.pc_cpt.id,
                    "status": AttestedCode.Status.ACCEPTED,
                },
                {
                    "proposed_code_id": self.pc_reject.id,
                    "status": AttestedCode.Status.REJECTED,
                },
            ],
            request=None,
        )
        self.assertEqual(len(attested), 3)

        self.pc_accept.refresh_from_db()
        self.pc_cpt.refresh_from_db()
        self.pc_reject.refresh_from_db()
        self.assertEqual(self.pc_accept.status, ProposedCode.Status.CONFIRMED)
        self.assertEqual(self.pc_cpt.status, ProposedCode.Status.CONFIRMED)
        self.assertEqual(self.pc_reject.status, ProposedCode.Status.REJECTED)

        self.encounter.refresh_from_db()
        self.assertEqual(self.encounter.status, Encounter.Status.ATTESTED)
        self.assertEqual(self.encounter.attested_codes.count(), 3)

    def test_attest_codes_requires_diagnosis_and_procedure(self):
        with self.assertRaises(ValueError) as ctx:
            encounter_services.attest_codes(
                self.encounter,
                items=[
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": AttestedCode.Status.ACCEPTED,
                    },
                    {
                        "proposed_code_id": self.pc_reject.id,
                        "status": AttestedCode.Status.REJECTED,
                    },
                ],
            )
        self.assertIn("procedure", str(ctx.exception).lower())

    def test_attest_endpoint_confirms_selected_proposals(self):
        url = f"/api/encounters/{self.encounter.id}/attest/"
        response = self.client.post(
            url,
            {
                "accept_all": False,
                "code_ids": [self.pc_accept.id, self.pc_cpt.id],
                "generate_claim": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["attested_count"], 2)

        self.pc_accept.refresh_from_db()
        self.pc_cpt.refresh_from_db()
        self.pc_reject.refresh_from_db()
        self.assertEqual(self.pc_accept.status, ProposedCode.Status.CONFIRMED)
        self.assertEqual(self.pc_cpt.status, ProposedCode.Status.CONFIRMED)
        self.assertEqual(self.pc_reject.status, ProposedCode.Status.PROPOSED)
        self.assertEqual(
            self.encounter.attested_codes.filter(code="M25.512").count(), 1
        )

    def test_attestation_endpoint_items_happy_path_creates_claim(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "accepted",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "modified",
                        "code": "97112",
                        "description": "Neuromuscular reeducation",
                    },
                    {
                        "proposed_code_id": self.pc_reject.id,
                        "status": "rejected",
                    },
                ],
                "generate_claim": True,
                "fire_eligibility": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["attested_count"], 3)
        self.assertEqual(
            response.data["encounter_status"], Encounter.Status.CLAIM_GENERATED
        )
        self.assertIsNotNone(response.data["claim"])

        modified = self.encounter.attested_codes.get(proposed_code=self.pc_cpt)
        self.assertEqual(modified.status, AttestedCode.Status.MODIFIED)
        self.assertEqual(modified.code, "97112")

        rejected = self.encounter.attested_codes.get(proposed_code=self.pc_reject)
        self.assertEqual(rejected.status, AttestedCode.Status.REJECTED)

        claim = Claim.objects.get(pk=response.data["claim"]["id"])
        line_attested_ids = set(
            claim.lines.values_list("attested_code_id", flat=True)
        )
        self.assertIn(modified.id, line_attested_ids)
        self.assertNotIn(rejected.id, line_attested_ids)

    def test_attestation_endpoint_rejects_diagnosis_only(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "accepted",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "rejected",
                    },
                ],
                "generate_claim": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_attestation_endpoint_rejects_all_rejected(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "rejected",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "rejected",
                    },
                ],
                "generate_claim": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_attestation_omitted_proposals_stay_proposed(self):
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "accepted",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "accepted",
                    },
                ],
                "generate_claim": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.pc_reject.refresh_from_db()
        self.assertEqual(self.pc_reject.status, ProposedCode.Status.PROPOSED)

    def test_attest_alias_still_works(self):
        url = f"/api/encounters/{self.encounter.id}/attest/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "accepted",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "accepted",
                    },
                ],
                "generate_claim": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["encounter_status"], Encounter.Status.ATTESTED)

    def test_attestation_claim_failure_keeps_attested_status(self):
        self.patient.emirates_id = ""
        self.patient.save(update_fields=["emirates_id"])
        url = f"/api/encounters/{self.encounter.id}/attestation/"
        response = self.client.post(
            url,
            {
                "items": [
                    {
                        "proposed_code_id": self.pc_accept.id,
                        "status": "accepted",
                    },
                    {
                        "proposed_code_id": self.pc_cpt.id,
                        "status": "accepted",
                    },
                ],
                "generate_claim": True,
                "fire_eligibility": False,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            response.data["encounter_status"], Encounter.Status.ATTESTED
        )
        self.assertIn("hint", response.data)
        self.encounter.refresh_from_db()
        self.assertEqual(self.encounter.status, Encounter.Status.ATTESTED)


class ProposeAttestClaimAssemblyRegressionTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test Org", emirate="dubai")
        self.fac = Facility.objects.create(organization=self.org, name="Main", code="M")
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="MRN-ENC-3",
            first_name="Noor",
            last_name="Ali",
            emirates_id="784-1992-1111111-1",
        )
        Coverage.objects.create(
            patient=self.patient, payer=self.payer, member_id="M3", status="active"
        )
        self.user = User.objects.create_user(
            email="flow-clinician@test.com", full_name="Clinician", password="x"
        )
        self.encounter = Encounter.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            clinician=self.user,
            encounter_date=timezone.now(),
            status=Encounter.Status.TRANSCRIBED,
            transcript="shoulder pain PT",
        )

    def test_propose_attest_then_claim_assembly(self):
        created_codes, _ = encounter_services.propose_codes(
            self.encounter,
            codes=[
                {
                    "code_system": "ICD10",
                    "code": "M25.512",
                    "description": "Pain in left shoulder",
                    "evidence_text": "shoulder pain",
                    "confidence": 0.91,
                },
                {
                    "code_system": "CPT",
                    "code": "97110",
                    "description": "Therapeutic exercises",
                    "evidence_text": "PT",
                    "confidence": 0.87,
                },
            ],
        )
        self.assertEqual(len(created_codes), 2)
        self.assertTrue(
            all(c.status == ProposedCode.Status.PROPOSED for c in created_codes)
        )

        attested = encounter_services.attest_codes(
            self.encounter,
            items=[
                {
                    "proposed_code_id": c.id,
                    "status": AttestedCode.Status.ACCEPTED,
                }
                for c in created_codes
            ],
        )
        self.assertEqual(len(attested), 2)
        for c in created_codes:
            c.refresh_from_db()
            self.assertEqual(c.status, ProposedCode.Status.CONFIRMED)

        claim, created = claim_assembly_service.create_from_attested_encounter(
            self.encounter,
            fire_eligibility=False,
            unit_price_default=Decimal("100.00"),
        )
        self.assertTrue(created)
        self.assertEqual(claim.status, Claim.Status.READY_FOR_ELIGIBILITY)
        self.assertGreaterEqual(claim.lines.count(), 1)

        self.encounter.refresh_from_db()
        self.assertEqual(self.encounter.status, Encounter.Status.CLAIM_GENERATED)

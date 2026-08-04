from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from apps.accounts.models import Facility, Organization
from apps.claims.exceptions import ClaimAssemblyError, InvalidClaimTransition
from apps.claims.models import Claim, Coverage, Patient, Payer
from apps.claims.services.assembly import claim_assembly_service
from apps.claims.services.status import claim_status_service
from apps.encounters.models import AttestedCode, Encounter, ProposedCode

User = get_user_model()


class ClaimStatusFSMTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test Org", emirate="dubai")
        self.fac = Facility.objects.create(organization=self.org, name="Main", code="M")
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="MRN-1",
            first_name="Fatima",
            last_name="Al Mansouri",
            emirates_id="784-1988-1234567-1",
        )
        Coverage.objects.create(
            patient=self.patient, payer=self.payer, member_id="M1", status="active"
        )
        self.user = User.objects.create_user(
            email="c@test.com", full_name="Clinician", password="x"
        )
        self.encounter = Encounter.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            clinician=self.user,
            encounter_date=timezone.now(),
            status=Encounter.Status.ATTESTED,
        )
        self.claim = Claim.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            payer=self.payer,
            encounter=self.encounter,
            claim_number="CLM-9001",
            status=Claim.Status.READY_FOR_ELIGIBILITY,
        )

    def test_legal_transition(self):
        claim_status_service.transition(
            self.claim,
            to_status=Claim.Status.ELIGIBILITY_PENDING,
            reason="start",
            source="test",
        )
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.ELIGIBILITY_PENDING)
        self.assertEqual(self.claim.status_history.count(), 1)

    def test_eligible_path_uses_eligibility_done(self):
        claim_status_service.transition(
            self.claim,
            to_status=Claim.Status.ELIGIBILITY_PENDING,
            reason="start",
            source="test",
        )
        claim_status_service.transition(
            self.claim,
            to_status=Claim.Status.ELIGIBILITY_DONE,
            reason="eligible",
            source="test",
        )
        claim_status_service.transition(
            self.claim,
            to_status=Claim.Status.READY_FOR_PREAUTH,
            reason="hand off",
            source="test",
        )
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.READY_FOR_PREAUTH)
        self.assertEqual(self.claim.status_history.count(), 3)


class ClaimAssemblyTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test Org", emirate="dubai")
        self.fac = Facility.objects.create(organization=self.org, name="Main", code="M")
        self.payer = Payer.objects.create(code="DAMAN", name="Daman")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="MRN-2",
            first_name="Fatima",
            last_name="Al Mansouri",
            emirates_id="784-1988-1234567-1",
        )
        Coverage.objects.create(
            patient=self.patient, payer=self.payer, member_id="M1", status="active"
        )
        self.user = User.objects.create_user(
            email="c2@test.com", full_name="Clinician", password="x"
        )
        self.encounter = Encounter.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            clinician=self.user,
            encounter_date=timezone.now(),
            status=Encounter.Status.ATTESTED,
            transcript="shoulder pain",
        )
        AttestedCode.objects.create(
            encounter=self.encounter,
            clinician=self.user,
            code_system=ProposedCode.CodeSystem.ICD10,
            code="M25.512",
            description="Pain in left shoulder",
            status=AttestedCode.Status.ACCEPTED,
            proposed_code=ProposedCode.objects.create(
                encounter=self.encounter,
                code_system=ProposedCode.CodeSystem.ICD10,
                code="M25.512",
                description="Pain in left shoulder",
                evidence_text="shoulder pain",
                confidence=0.9,
                status=ProposedCode.Status.CONFIRMED,
            ),
        )
        AttestedCode.objects.create(
            encounter=self.encounter,
            clinician=self.user,
            code_system=ProposedCode.CodeSystem.CPT,
            code="97110",
            description="Therapeutic exercises",
            status=AttestedCode.Status.ACCEPTED,
            proposed_code=ProposedCode.objects.create(
                encounter=self.encounter,
                code_system=ProposedCode.CodeSystem.CPT,
                code="97110",
                description="Therapeutic exercises",
                evidence_text="PT",
                confidence=0.85,
                status=ProposedCode.Status.CONFIRMED,
            ),
        )

    def test_assemble_idempotent(self):
        claim1, created1 = claim_assembly_service.create_from_attested_encounter(
            self.encounter,
            fire_eligibility=False,
            unit_price_default=Decimal("100.00"),
        )
        claim2, created2 = claim_assembly_service.create_from_attested_encounter(
            self.encounter, fire_eligibility=False
        )
        self.assertTrue(created1)
        self.assertFalse(created2)
        self.assertEqual(claim1.pk, claim2.pk)
        self.assertEqual(claim1.status, Claim.Status.READY_FOR_ELIGIBILITY)
        self.assertGreaterEqual(claim1.lines.count(), 1)

    def test_requires_emirates_id(self):
        self.patient.emirates_id = ""
        self.patient.save(update_fields=["emirates_id"])
        with self.assertRaises(ClaimAssemblyError):
            claim_assembly_service.create_from_attested_encounter(
                self.encounter, fire_eligibility=False
            )

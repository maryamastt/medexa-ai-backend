"""Tests for submission handoff + DHPO sim transport and inbox SLA sort."""

from datetime import timedelta

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Facility, Organization
from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.services import handoff_to_submission, submit_claim_to_dhpo
from apps.claims.models import Claim, ClaimLine, Coverage, InboxItem, Patient, Payer


class InboxSlaSortTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Inbox Org")
        self.client = APIClient()
        now = timezone.now()
        self.later = InboxItem.objects.create(
            organization=self.org,
            item_type="preauth_review",
            title="later",
            status="open",
            sla_due_at=now + timedelta(hours=5),
        )
        self.sooner = InboxItem.objects.create(
            organization=self.org,
            item_type="preauth_review",
            title="sooner",
            status="open",
            sla_due_at=now + timedelta(hours=1),
        )
        self.no_sla = InboxItem.objects.create(
            organization=self.org,
            item_type="preauth_review",
            title="none",
            status="open",
            sla_due_at=None,
        )

    def test_list_orders_by_sla_due_at_asc_nulls_last(self):
        resp = self.client.get(reverse("inbox-list"), {"organization": self.org.id})
        self.assertEqual(resp.status_code, 200)
        rows = resp.data if isinstance(resp.data, list) else resp.data["results"]
        ids = [r["id"] for r in rows]
        self.assertEqual(ids[0], self.sooner.id)
        self.assertEqual(ids[1], self.later.id)
        self.assertEqual(ids[-1], self.no_sla.id)


class DhpoSubmitTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Sub Org")
        self.fac = Facility.objects.create(
            organization=self.org, name="F1", code="F1"
        )
        self.payer = Payer.objects.create(code="SUBPAY", name="Sub Payer")
        self.patient = Patient.objects.create(
            organization=self.org,
            facility=self.fac,
            mrn="SUB-1",
            first_name="A",
            last_name="B",
        )
        self.coverage = Coverage.objects.create(
            patient=self.patient,
            payer=self.payer,
            member_id="M1",
            status=Coverage.Status.ACTIVE,
        )
        self.claim = Claim.objects.create(
            organization=self.org,
            facility=self.fac,
            patient=self.patient,
            payer=self.payer,
            coverage=self.coverage,
            claim_number="CLM-SUB-1",
            status=Claim.Status.PREAUTH_DONE,
        )
        ClaimLine.objects.create(
            claim=self.claim, line_number=1, cpt_code="97110", icd_codes=[]
        )
        self.client = APIClient()

    def test_sim_submit_acks_and_marks_claim_submitted(self):
        submission = handoff_to_submission(self.claim)
        self.claim.refresh_from_db()
        self.assertEqual(submission.status, ClaimSubmission.Status.READY)
        self.assertEqual(self.claim.status, Claim.Status.APPROVED)

        submission, mode = submit_claim_to_dhpo(submission)
        self.assertEqual(mode, "sim")
        self.assertEqual(submission.status, ClaimSubmission.Status.ACKNOWLEDGED)
        self.assertTrue(submission.dhpo_reference.startswith("DHPO-SIM-"))
        self.claim.refresh_from_db()
        self.assertEqual(self.claim.status, Claim.Status.SUBMITTED)

    def test_api_submit_endpoint(self):
        submission = handoff_to_submission(self.claim)
        url = reverse(
            "submission-dhpo-submit",
            kwargs={"claim_id": self.claim.id, "pk": submission.id},
        )
        resp = self.client.post(url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["status"], ClaimSubmission.Status.ACKNOWLEDGED)
        self.assertEqual(resp.data["transport"], "sim")

    def test_scrub_rejects_without_cpt(self):
        self.claim.lines.all().update(cpt_code="")
        submission = handoff_to_submission(self.claim)
        submission, _mode = submit_claim_to_dhpo(submission)
        self.assertEqual(submission.status, ClaimSubmission.Status.REJECTED)
        self.assertIn("missing_cpt", submission.rejection_reason)
        self.claim.refresh_from_db()
        self.assertNotEqual(self.claim.status, Claim.Status.SUBMITTED)

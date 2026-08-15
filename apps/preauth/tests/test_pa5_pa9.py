"""
PA-5…PA-9 unit tests — FSM, SLA, BRVR/rail, events (no DB for pure paths).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from django.test import SimpleTestCase

from apps.common.enums import ReviewStatus, SubmissionStatus
from apps.preauth.events import emit, recent_events, sla_status
from apps.preauth.fsm import IllegalTransition, assert_hitl_may_accept, assert_may_submit
from apps.preauth.rail import (
    brvr_preflight,
    build_prior_request_xml,
    reset_rail_state_for_tests,
    submit_prior_request,
)
from apps.preauth.types import ClinicalSnapshot


def _snap(**kwargs) -> ClinicalSnapshot:
    base = dict(
        tenant_id=uuid4(),
        order_id=uuid4(),
        patient_id=uuid4(),
        visit_id=None,
        encounter_id=None,
        facility_id="DHA-F-1",
        clinician_id="DHA-P-1",
        department="OPD",
        service_code="95806",
        service_label="Home sleep study",
        payer_code="SUKOON",
        coverage_id=None,
        emirate=None,
        diagnoses=("G47.33",),
        facts={"quantity": 1},
    )
    base.update(kwargs)
    return ClinicalSnapshot(**base)


class HitlFsmTests(SimpleTestCase):
    databases = []

    def test_accept_only_from_pending_or_escalated(self):
        assert_hitl_may_accept(review_status=ReviewStatus.PENDING)
        assert_hitl_may_accept(review_status=ReviewStatus.ESCALATED)
        with self.assertRaises(IllegalTransition):
            assert_hitl_may_accept(review_status=ReviewStatus.ACCEPTED)

    def test_submit_requires_hitl_and_ready(self):
        assert_may_submit(
            review_status=ReviewStatus.ACCEPTED,
            submission_status=SubmissionStatus.READY,
        )
        assert_may_submit(
            review_status=ReviewStatus.CHANGED,
            submission_status=SubmissionStatus.READY,
        )
        with self.assertRaises(IllegalTransition):
            assert_may_submit(
                review_status=ReviewStatus.PENDING,
                submission_status=SubmissionStatus.READY,
            )
        with self.assertRaises(IllegalTransition):
            assert_may_submit(
                review_status=ReviewStatus.ACCEPTED,
                submission_status=SubmissionStatus.NOT_READY,
            )
        with self.assertRaises(IllegalTransition):
            assert_may_submit(
                review_status=ReviewStatus.ACCEPTED,
                submission_status=SubmissionStatus.SUBMITTED,
            )


class SlaTests(SimpleTestCase):
    databases = []

    def test_sla_near_breach_and_breach(self):
        now = datetime(2026, 8, 15, 12, 0, tzinfo=timezone.utc)
        ok = sla_status(
            started_at=now - timedelta(minutes=20),
            now=now,
            window=timedelta(hours=1),
        )
        self.assertFalse(ok.near_breach)
        self.assertFalse(ok.breached)

        near = sla_status(
            started_at=now - timedelta(minutes=55),
            now=now,
            window=timedelta(hours=1),
            near_breach_within=timedelta(minutes=10),
        )
        self.assertTrue(near.near_breach)
        self.assertFalse(near.breached)

        late = sla_status(
            started_at=now - timedelta(hours=2),
            now=now,
            window=timedelta(hours=1),
        )
        self.assertTrue(late.breached)
        self.assertEqual(late.remaining_seconds, 0)


class RailTests(SimpleTestCase):
    databases = []

    def setUp(self):
        reset_rail_state_for_tests()

    def test_brvr_blocks_missing_facility(self):
        report = brvr_preflight(_snap(facility_id=""))
        self.assertFalse(report.ok)
        codes = {i.code for i in report.issues if i.blocking}
        self.assertIn("ECL-VR-FACILITY", codes)

    def test_xml_contains_tokenized_eid(self):
        xml = build_prior_request_xml(snapshot=_snap())
        self.assertIn("[TOKENIZED]", xml)
        self.assertIn("PriorRequest", xml)
        self.assertIn("95806", xml)

    def test_idempotent_rail_submit(self):
        snap = _snap()
        a = submit_prior_request(snapshot=snap, idempotency_key="k-1")
        b = submit_prior_request(snapshot=snap, idempotency_key="k-1")
        self.assertTrue(a.ok)
        self.assertTrue(b.ok)
        self.assertTrue(b.duplicate)
        self.assertEqual(a.rail_ref, b.rail_ref)

    def test_circuit_opens_after_failures(self):
        snap = _snap()
        for i in range(5):
            r = submit_prior_request(
                snapshot=snap, idempotency_key=f"fail-{i}", force_fail=True
            )
            self.assertFalse(r.ok)
        open_r = submit_prior_request(snapshot=snap, idempotency_key="after")
        self.assertTrue(open_r.circuit_open)


class EventTests(SimpleTestCase):
    databases = []

    def test_emit_ring_buffer(self):
        tid = uuid4()
        emit(
            "preauth.assessed",
            tenant_id=tid,
            correlation_id="c1",
            payload={"ok": True},
        )
        rows = recent_events(limit=5)
        self.assertTrue(any(r["type"] == "preauth.assessed" for r in rows))

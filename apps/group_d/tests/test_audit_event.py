"""
WP-39 — AuditEvent type / profile / mapper / validator tests.

Read-only (`to_fhir` only, see audit_event_mapper.py) — no round-trip test,
only assembly correctness and validation.
"""
from __future__ import annotations

from django.test import TestCase

from apps.audit.models import AuditEvent
from apps.common.enums import AuditAction
from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.audit_event_mapper import to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.validator import validate_resource
from apps.rules.models import ResolutionCategory


class AuditEventMapperTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("audit-event-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-AUDIT", "Audit Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.audit.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-AUDIT-1", emirates_id="784-1996-6666666-1", full_name="Khalid Al Mazrouei"
        )
        self.case, _encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-AUDIT-1"
        )

    def _make_event(self, **overrides) -> AuditEvent:
        event = AuditEvent.objects.create(
            tenant=self.tenant,
            case=overrides.pop("case", self.case),
            actor=overrides.pop("actor", "agent:eligibility-agent"),
            action=overrides.pop("action", AuditAction.APPROVE),
            detail=overrides.pop("detail", "Case auto-approved by eligibility agent."),
            **overrides,
        )
        # sequence/prev_hash/hash are set by the trg_audit_event_chain BEFORE
        # INSERT trigger; Django's INSERT doesn't return them, so the
        # in-memory instance needs a refresh to see the trigger-computed values.
        event.refresh_from_db()
        return event

    def test_to_fhir_produces_valid_resource(self):
        event = self._make_event()
        resource = to_fhir(event)

        self.assertEqual(resource["resourceType"], "AuditEvent")
        self.assertEqual(resource["type"]["code"], "Approve")
        self.assertEqual(resource["outcome"], "0")
        self.assertEqual(resource["outcomeDesc"], "Case auto-approved by eligibility agent.")
        self.assertEqual(resource["agent"][0]["who"]["display"], "agent:eligibility-agent")
        self.assertEqual(len(resource["entity"]), 1)
        # sequence/hash are trigger-computed — just assert they made it through.
        self.assertTrue(any("audit-event-sequence" in e["url"] for e in resource["extension"]))
        self.assertTrue(any("audit-event-hash" in e["url"] for e in resource["extension"]))

        result = validate_resource(resource, "AuditEvent")
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_hash_chain_links_second_event_to_first(self):
        first = self._make_event()
        second = self._make_event(detail="Second event.")

        first_resource = to_fhir(first)
        second_resource = to_fhir(second)

        first_hash = next(
            e["valueString"] for e in first_resource["extension"] if e["url"].endswith("audit-event-hash")
        )
        second_prev_hash = next(
            e["valueString"] for e in second_resource["extension"] if e["url"].endswith("audit-event-prev-hash")
        )
        self.assertEqual(first_hash, second_prev_hash)

    def test_reason_category_and_notes_round_trip_as_extensions(self):
        category, _ = ResolutionCategory.objects.get_or_create(
            key="audit-test-category", defaults={"label": "Audit Test Category"}
        )
        event = self._make_event(reason_category=category, reason_notes="Escalated per SLA breach.")
        resource = to_fhir(event)

        reason_category_ext = next(
            e for e in resource["extension"] if e["url"].endswith("audit-event-reason-category")
        )
        reason_notes_ext = next(e for e in resource["extension"] if e["url"].endswith("audit-event-reason-notes"))
        self.assertEqual(reason_category_ext["valueString"], "audit-test-category")
        self.assertEqual(reason_notes_ext["valueString"], "Escalated per SLA breach.")

    def test_event_without_case_has_no_entity(self):
        event = self._make_event(case=None)
        resource = to_fhir(event)
        self.assertEqual(resource.get("entity", []), [])

    def test_missing_agent_is_rejected(self):
        resource = to_fhir(self._make_event())
        resource["agent"] = []
        result = validate_resource(resource, "AuditEvent")
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "audit-1" for e in result.errors))

    def test_invalid_action_code_is_rejected(self):
        resource = to_fhir(self._make_event())
        resource["type"]["code"] = "Not A Real Action"
        result = validate_resource(resource, "AuditEvent")
        self.assertFalse(result.valid)

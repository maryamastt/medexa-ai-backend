"""
WP-40 — Provenance type / profile / mapper / validator tests.

Read-only (`to_fhir` only, see provenance_mapper.py) — no round-trip test.
"""
from __future__ import annotations

from django.test import TestCase

from apps.agents.models import ModelInvocationLog
from apps.audit.models import Provenance
from apps.common.enums import AgentKind, ModelId
from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.provenance_mapper import to_fhir
from apps.group_d.tests._fixtures import make_case_with_encounter, make_patient, make_payer, make_reviewer, make_tenant
from apps.group_d.validation.validator import validate_resource


class ProvenanceMapperTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("provenance-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-PROV", "Provenance Test Payer")
        self.reviewer = make_reviewer(self.tenant, "gd.provenance.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-PROV-1", emirates_id="784-1997-7777777-1", full_name="Noura Al Nuaimi"
        )
        self.case, _encounter, _visit, _note = make_case_with_encounter(
            self.tenant, self.patient, self.payer, self.reviewer, case_ref="CASE-PROV-1"
        )

    def _make_provenance(self, **overrides) -> Provenance:
        return Provenance.objects.create(
            tenant=self.tenant,
            resource_type=overrides.pop("resource_type", "Claim"),
            resource_id=overrides.pop("resource_id", self.case.id),
            source=overrides.pop("source", "eligibility-agent"),
            agent=overrides.pop("agent", None),
            rule_ids=overrides.pop("rule_ids", []),
            **overrides,
        )

    def test_to_fhir_produces_valid_resource(self):
        provenance = self._make_provenance(rule_ids=["RULE-1", "RULE-2"])
        resource = to_fhir(provenance)

        self.assertEqual(resource["resourceType"], "Provenance")
        self.assertEqual(resource["target"][0]["reference"], f"Claim/{self.case.id}")
        self.assertEqual(resource["agent"][0]["who"]["display"], "eligibility-agent")
        rule_exts = [e for e in resource["extension"] if e["url"].endswith("provenance-rule-cited")]
        self.assertEqual({e["valueString"] for e in rule_exts}, {"RULE-1", "RULE-2"})

        result = validate_resource(resource, "Provenance")
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_optional_agent_field_adds_second_agent(self):
        provenance = self._make_provenance(agent="reviewer:jane.doe")
        resource = to_fhir(provenance)
        self.assertEqual(len(resource["agent"]), 2)
        self.assertEqual(resource["agent"][1]["who"]["display"], "reviewer:jane.doe")

    def test_model_invocation_is_carried_as_extension(self):
        invocation = ModelInvocationLog.objects.create(
            tenant=self.tenant,
            agent=AgentKind.ELIGIBILITY,
            model=ModelId.CLAUDE_SONNET,
            prompt_version="v1",
        )
        provenance = self._make_provenance(model_invocation=invocation)
        resource = to_fhir(provenance)
        invocation_ext = next(
            e for e in resource["extension"] if e["url"].endswith("provenance-model-invocation")
        )
        self.assertEqual(invocation_ext["valueIdentifier"]["value"], str(invocation.id))

    def test_missing_target_is_rejected(self):
        resource = to_fhir(self._make_provenance())
        resource["target"] = []
        result = validate_resource(resource, "Provenance")
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "prov-1" for e in result.errors))

    def test_missing_agent_is_rejected(self):
        resource = to_fhir(self._make_provenance())
        resource["agent"] = []
        result = validate_resource(resource, "Provenance")
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "prov-2" for e in result.errors))

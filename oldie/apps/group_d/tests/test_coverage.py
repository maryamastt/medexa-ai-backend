"""
WP-33 — Coverage type / profile / mapper / validator round-trip tests.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from django.test import TestCase

from apps.accounts.models import Tenant
from apps.claims.models import Coverage, Patient, Payer, RefBenefitPackage, Tpa
from apps.common.enums import CoverageStatus, NetworkStatus
from apps.common.tenancy import set_tenant_context
from apps.group_d.mappers.coverage_mapper import apply_fhir_to_coverage, to_fhir
from apps.group_d.validation.resolvers import make_orm_resolver
from apps.group_d.validation.validator import validate_resource

RESOLVER = make_orm_resolver(
    {"Patient": Patient, "Payer": Payer, "Tpa": Tpa},
    identifier_lookup_field={"Payer": "payer_code", "Tpa": "tpa_code"},
)


class CoverageMapperRoundTripTests(TestCase):
    def setUp(self):
        self.tenant = Tenant.objects.create(name="Group D Coverage Tenant", slug="group-d-coverage-test")
        set_tenant_context(self.tenant.id)

        self.payer, _ = Payer.objects.get_or_create(
            payer_code="DAMAN-GD", defaults={"name": "Daman"}
        )
        self.tpa, _ = Tpa.objects.get_or_create(
            tpa_code="TPA-GD", defaults={"name": "Nextcare"}
        )
        self.package, _ = RefBenefitPackage.objects.get_or_create(
            code="GOLD-GD", defaults={"description": "Gold Plan"}
        )

        self.patient = Patient(tenant=self.tenant, mrn="MRN-COV-1")
        self.patient.set_emirates_id("784-1991-1111111-1")
        self.patient.set_full_name("Ahmed Al Suwaidi")
        self.patient.save()

    def _make_coverage(self, **overrides) -> Coverage:
        coverage = Coverage(
            tenant=self.tenant,
            patient=self.patient,
            payer=self.payer,
            tpa=overrides.pop("tpa", self.tpa),
            plan_name=overrides.pop("plan_name", "Gold Individual"),
            coverage_type=overrides.pop("coverage_type", "Medical"),
            network_status=overrides.pop("network_status", NetworkStatus.IN_NETWORK),
            effective_from=overrides.pop("effective_from", dt.date(2026, 1, 1)),
            effective_to=overrides.pop("effective_to", dt.date(2026, 12, 31)),
            deductible_aed=overrides.pop("deductible_aed", Decimal("500.00")),
            deductible_remaining_aed=overrides.pop("deductible_remaining_aed", Decimal("250.00")),
            referral_required=overrides.pop("referral_required", True),
            status=overrides.pop("status", CoverageStatus.ACTIVE),
            contract=overrides.pop("contract", "CONTRACT-001"),
            package_name=overrides.pop("package_name", self.package),
            policy_start_date=overrides.pop("policy_start_date", dt.date(2026, 1, 1)),
            renewal_date=overrides.pop("renewal_date", dt.date(2027, 1, 1)),
            expiry_date=overrides.pop("expiry_date", dt.date(2027, 1, 1)),
            gross_premium_aed=overrides.pop("gross_premium_aed", Decimal("12000.00")),
            policy_holder=overrides.pop("policy_holder", "Ahmed Al Suwaidi Employer LLC"),
            company_id=overrides.pop("company_id", "COMP-001"),
            relation=overrides.pop("relation", "Self"),
            relation_to=overrides.pop("relation_to", "N/A"),
            **overrides,
        )
        coverage.set_member_id("MEMBER-GD-1")
        coverage.set_policy_number("POLICY-GD-1")
        coverage.save()
        return coverage

    def test_to_fhir_produces_valid_resource(self):
        coverage = self._make_coverage()
        resource = to_fhir(coverage)

        self.assertEqual(resource["resourceType"], "Coverage")
        self.assertEqual(resource["status"], "active")
        self.assertEqual(resource["period"]["start"], "2026-01-01")
        self.assertEqual(resource["period"]["end"], "2026-12-31")
        self.assertEqual(len(resource["payor"]), 2)  # payer + tpa

        systems = {i["system"]: i["value"] for i in resource["identifier"]}
        self.assertEqual(systems["https://fhir.medexa.ai/identifier/member-id"], "MEMBER-GD-1")
        self.assertEqual(systems["https://fhir.medexa.ai/identifier/policy-number"], "POLICY-GD-1")

        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertTrue(result.valid, msg=result.as_dict())

    def test_round_trip_db_to_fhir_to_db_preserves_fields(self):
        original = self._make_coverage()
        resource = to_fhir(original)

        rebuilt = apply_fhir_to_coverage(
            resource,
            tenant=self.tenant,
            patient=self.patient,
            payer=self.payer,
            tpa=self.tpa,
            package=self.package,
        )

        self.assertEqual(rebuilt.get_member_id(), original.get_member_id())
        self.assertEqual(rebuilt.get_policy_number(), original.get_policy_number())
        self.assertEqual(rebuilt.status, original.status)
        self.assertEqual(rebuilt.coverage_type, original.coverage_type)
        self.assertEqual(rebuilt.relation, original.relation)
        self.assertEqual(rebuilt.effective_from.isoformat(), original.effective_from.isoformat())
        self.assertEqual(rebuilt.effective_to.isoformat(), original.effective_to.isoformat())
        self.assertEqual(rebuilt.plan_name, original.plan_name)
        self.assertEqual(rebuilt.contract, original.contract)
        self.assertEqual(rebuilt.package_name_id, original.package_name_id)
        self.assertEqual(Decimal(str(rebuilt.deductible_aed)), original.deductible_aed)
        self.assertEqual(
            Decimal(str(rebuilt.deductible_remaining_aed)), original.deductible_remaining_aed
        )
        self.assertEqual(rebuilt.network_status, original.network_status)
        self.assertEqual(
            rebuilt.policy_start_date.isoformat() if isinstance(rebuilt.policy_start_date, dt.date) else rebuilt.policy_start_date,
            original.policy_start_date.isoformat(),
        )
        self.assertEqual(Decimal(str(rebuilt.gross_premium_aed)), original.gross_premium_aed)
        self.assertEqual(rebuilt.policy_holder, original.policy_holder)
        self.assertEqual(rebuilt.company_id, original.company_id)
        self.assertEqual(rebuilt.relation_to, original.relation_to)
        self.assertEqual(rebuilt.referral_required, original.referral_required)
        self.assertEqual(rebuilt.fhir_coverage_id, str(original.id))

    def test_missing_member_id_is_rejected(self):
        resource = to_fhir(self._make_coverage())
        resource["identifier"] = [
            i for i in resource["identifier"]
            if i["system"] != "https://fhir.medexa.ai/identifier/member-id"
        ]
        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "cov-1" for e in result.errors))

    def test_missing_payor_is_rejected(self):
        resource = to_fhir(self._make_coverage())
        resource["payor"] = []
        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code in ("cov-2", "required") for e in result.errors))

    def test_unresolvable_payor_reference_is_rejected(self):
        resource = to_fhir(self._make_coverage())
        resource["payor"][0]["identifier"]["value"] = "NON-EXISTENT-PAYER"
        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

    def test_unresolvable_beneficiary_reference_is_rejected(self):
        resource = to_fhir(self._make_coverage())
        resource["beneficiary"]["reference"] = "Patient/00000000-0000-0000-0000-000000000000"
        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)
        self.assertTrue(any(e.code == "reference-not-found" for e in result.errors))

    def test_invalid_status_code_is_rejected(self):
        resource = to_fhir(self._make_coverage())
        resource["status"] = "not-a-real-status"
        result = validate_resource(resource, "Coverage", reference_resolver=RESOLVER)
        self.assertFalse(result.valid)

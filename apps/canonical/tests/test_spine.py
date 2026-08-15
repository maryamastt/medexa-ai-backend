"""Slice A spine — no database required."""

from __future__ import annotations

from uuid import uuid4

from django.test import SimpleTestCase

from apps.canonical.constants import EMIRATES_ID_SYSTEM
from apps.canonical.errors import CanonicalValidationError
from apps.canonical.identifiers import DefaultIdentifierService
from apps.canonical.lineage import LineageError, assert_decision_split
from apps.canonical.provenance import MemoryProvenanceWriter
from apps.canonical.quarantine import MemoryQuarantineStore, redact_for_quarantine
from apps.canonical.services import CanonicalWriteService, MemoryAuditWriter
from apps.canonical.store.memory import MemoryFhirStore
from apps.canonical.terminology import MemoryTerminologyService
from apps.canonical.validation.pipeline import Wp41Validator


class IdentifierTests(SimpleTestCase):
    databases = []

    def setUp(self):
        self.ids = DefaultIdentifierService()
        self.tenant = "11111111-1111-1111-1111-111111111111"

    def test_token_stable_within_tenant(self):
        a = self.ids.tokenize(
            tenant_id=self.tenant, id_type="EMIRATES_ID", value="784-1988-1234567-1"
        )
        b = self.ids.tokenize(
            tenant_id=self.tenant, id_type="EMIRATES_ID", value="784198812345671"
        )
        self.assertEqual(a["token"], b["token"])
        self.assertTrue(a["token"].startswith("tok_"))
        self.assertEqual(a["masked"], "784-****-***4567-1")

    def test_token_differs_across_tenants(self):
        a = self.ids.tokenize(
            tenant_id=self.tenant, id_type="EMIRATES_ID", value="784-1988-1234567-1"
        )
        b = self.ids.tokenize(
            tenant_id="22222222-2222-2222-2222-222222222222",
            id_type="EMIRATES_ID",
            value="784-1988-1234567-1",
        )
        self.assertNotEqual(a["token"], b["token"])

    def test_lookup_hash_matches_encryption_helper(self):
        from apps.common.encryption import hash_value

        value = "784-1988-1234567-1"
        self.assertEqual(self.ids.lookup_hash(value), hash_value(value))

    def test_bad_eid_does_not_echo_value(self):
        with self.assertRaises(CanonicalValidationError) as ctx:
            self.ids.tokenize(
                tenant_id=self.tenant, id_type="EMIRATES_ID", value="not-an-eid"
            )
        body = ctx.exception.to_api_error("corr-1")
        self.assertNotIn("not-an-eid", str(body))
        self.assertIsNone(ctx.exception.issues[0].public_value())


class ValidatorTests(SimpleTestCase):
    databases = []

    def test_patient_bad_eid_fails(self):
        issues = Wp41Validator().validate(
            {
                "resourceType": "Patient",
                "identifier": [{"system": EMIRATES_ID_SYSTEM, "value": "123"}],
            }
        )
        self.assertTrue(issues)
        self.assertEqual(issues[0].issue, "format")

    def test_unknown_icd10_rejected(self):
        terms = MemoryTerminologyService({("ICD-10-CM", "I25.10"): "ASHD"})
        issues = Wp41Validator(terms).validate(
            {
                "resourceType": "Claim",
                "diagnosis": [
                    {"type": "Principal", "code": {"system": "ICD-10-CM", "code": "NOPE"}}
                ],
            }
        )
        self.assertIn("unknown_code", [i.issue for i in issues])

    def test_two_principals_rejected(self):
        issues = Wp41Validator().validate(
            {
                "resourceType": "Claim",
                "diagnosis": [
                    {"type": "Principal", "code": {"system": "ICD-10-CM", "code": "A"}},
                    {"type": "Principal", "code": {"system": "ICD-10-CM", "code": "B"}},
                ],
            }
        )
        self.assertTrue(any("principal" in i.issue for i in issues))


class LineageTests(SimpleTestCase):
    databases = []

    def test_model_cannot_sole_decide_claim_response(self):
        with self.assertRaises(LineageError):
            assert_decision_split(
                deciding_agent="model",
                rule_ids=[],
                model_invocation_id=uuid4(),
                resource_type="ClaimResponse",
            )

    def test_rule_plus_model_explanation_is_allowed(self):
        assert_decision_split(
            deciding_agent="rule",
            rule_ids=["PA-004"],
            model_invocation_id=uuid4(),
            resource_type="ClaimResponse",
        )


class WritePathTests(SimpleTestCase):
    databases = []

    def setUp(self):
        self.store = MemoryFhirStore()
        self.q = MemoryQuarantineStore()
        self.prov = MemoryProvenanceWriter()
        self.audit = MemoryAuditWriter()
        self.svc = CanonicalWriteService(
            validator=Wp41Validator(
                MemoryTerminologyService({("ICD-10-CM", "I25.10"): "ASHD"})
            ),
            store=self.store,
            quarantine=self.q,
            provenance=self.prov,
            audit=self.audit,
        )
        self.tenant = uuid4()

    def test_valid_patient_is_stored_and_provenanced(self):
        out = self.svc.write(
            {
                "resourceType": "Patient",
                "identifier": [
                    {"system": EMIRATES_ID_SYSTEM, "value": "784-1988-1234567-1"}
                ],
            },
            tenant_id=self.tenant,
            actor="system",
            source="test",
            deciding_agent="system",
        )
        self.assertEqual(out["resourceType"], "Patient")
        self.assertTrue(out["id"])
        self.assertEqual(len(self.prov.rows), 1)
        self.assertEqual(self.audit.rows[-1]["action"], "Canonical Put")
        # WP-39 / WP-40 FHIR projection on every successful put
        self.assertTrue(self.store.search("AuditEvent", tenant_id=self.tenant))
        self.assertTrue(self.store.search("Provenance", tenant_id=self.tenant))

    def test_invalid_is_quarantined_and_not_stored(self):
        with self.assertRaises(CanonicalValidationError):
            self.svc.write(
                {
                    "resourceType": "Patient",
                    "identifier": [{"system": EMIRATES_ID_SYSTEM, "value": "bad"}],
                },
                tenant_id=self.tenant,
                actor="ingest",
                source="test",
                deciding_agent="system",
            )
        self.assertEqual(self.store.search("Patient", tenant_id=self.tenant), [])
        self.assertEqual(len(self.q.rows), 1)
        self.assertNotIn("bad", str(self.q.rows[0]["payload"]))
        self.assertIn("[REDACTED]", str(self.q.rows[0]["payload"]))
        # Quarantine still emits AuditEvent (fail-closed trail)
        self.assertTrue(self.store.search("AuditEvent", tenant_id=self.tenant))


class MoneyInvariantTests(SimpleTestCase):
    databases = []

    def test_eob_paid_plus_share_gt_billed(self):
        issues = Wp41Validator().validate(
            {
                "resourceType": "ExplanationOfBenefit",
                "item": [
                    {
                        "extension": [
                            {
                                "url": "https://medexa.ae/fhir/StructureDefinition/billed-aed",
                                "valueString": "100",
                            },
                            {
                                "url": "https://medexa.ae/fhir/StructureDefinition/paid-aed",
                                "valueString": "80",
                            },
                            {
                                "url": "https://medexa.ae/fhir/StructureDefinition/patient-share-aed",
                                "valueString": "30",
                            },
                        ]
                    }
                ],
            }
        )
        self.assertTrue(any(i.issue == "paid_plus_share_gt_billed" for i in issues))

    def test_payment_reconciliation_must_balance(self):
        issues = Wp41Validator().validate(
            {
                "resourceType": "PaymentReconciliation",
                "paymentAmount": {"value": 100, "currency": "AED"},
                "detail": [{"amount": {"value": 40, "currency": "AED"}}],
            }
        )
        self.assertTrue(any(i.issue == "header_ne_sum_detail" for i in issues))


class RedactTests(SimpleTestCase):
    databases = []

    def test_redact_drops_eid_value(self):
        red = redact_for_quarantine(
            {
                "resourceType": "Patient",
                "identifier": [
                    {"system": EMIRATES_ID_SYSTEM, "value": "784-1988-1234567-1"}
                ],
            }
        )
        self.assertEqual(red["identifier"][0]["value"], "[REDACTED]")

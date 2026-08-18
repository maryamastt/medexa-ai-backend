"""WP-52 — BRVR register import + conformance engine tests."""
from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from xml.etree import ElementTree as ET

from django.test import TestCase
from django.utils import timezone

from apps.claims.models import Tpa
from apps.common.enums import EclaimTransactionType, EncounterType
from apps.integrations.edch.brvr.engine import validate_xml
from apps.integrations.edch.brvr.importer import import_brvr_register
from apps.integrations.edch.xml.claim_submission_builder import build_claim_submission_xml
from apps.rules.models import BrvrRule


def _xml(**overrides):
    today = timezone.localdate()
    kwargs = dict(
        sender_id="DHA-LIC-1",
        receiver_id="TPA-NC",
        payer_id="INS-DAMAN",
        provider_id="DHA-LIC-1",
        claim_id="CASE-BRVR-1",
        member_id="MEM-1",
        emirates_id="784-1990-1234567-1",
        disposition_flag="TEST",
        transaction_date=today,
        encounter_type=EncounterType.OUTPATIENT,
        encounter_start=today,
        encounter_end=None,
        facility_id="FAC-1",
        diagnoses=[{"type": "Principal", "code": "J02.9"}],
        activities=[
            {
                "id": "1",
                "start": today,
                "code": "99213",
                "quantity": Decimal("1"),
                "net": Decimal("150.00"),
                "clinician": "DR-1",
            }
        ],
        gross=Decimal("150.00"),
        patient_share=Decimal("0.00"),
        net=Decimal("150.00"),
    )
    kwargs.update(overrides)
    return build_claim_submission_xml(**kwargs)


class BrvrEngineTests(TestCase):
    def setUp(self):
        import_brvr_register()
        Tpa.objects.get_or_create(
            tpa_code="TPA-NC", defaults={"name": "Nextcare", "active": True}
        )

    def test_conformant_claim_passes(self):
        rendered = _xml()
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        self.assertTrue(result.passed, msg=result.cited_rule_ids())

    def test_missing_principal_cites_017(self):
        rendered = _xml(diagnoses=[{"type": "Secondary", "code": "R05"}])
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        self.assertFalse(result.passed)
        self.assertIn("ECL-VR-017", result.cited_rule_ids())
        finding = next(f for f in result.findings if f.ecl_vr_id == "ECL-VR-017")
        self.assertIn("Principal", finding.message)
        self.assertTrue(finding.required_fix)
        self.assertFalse(finding.local)

    def test_tpa_as_payer_cites_005_and_155(self):
        rendered = _xml(payer_id="TPA-NC", receiver_id="TPA-NC")
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        ids = result.cited_rule_ids()
        self.assertIn("ECL-VR-005", ids)
        self.assertIn("ECL-VR-155", ids)

    def test_unbalanced_net_cites_016(self):
        rendered = _xml(net=Decimal("150.00"), gross=Decimal("200.00"))
        root = ET.fromstring(rendered.xml_bytes)
        root.find("Claim/Net").text = "10.00"
        broken = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        result = validate_xml(
            broken,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
            today=timezone.localdate(),
        )
        self.assertIn("ECL-VR-016", result.cited_rule_ids())

    def test_inpatient_without_drg_cites_192(self):
        rendered = _xml(encounter_type=EncounterType.INPATIENT)
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        self.assertIn("ECL-VR-192", result.cited_rule_ids())

    def test_stale_transaction_date_cites_039(self):
        rendered = _xml(transaction_date=timezone.localdate() - timedelta(days=2))
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        self.assertIn("ECL-VR-039", result.cited_rule_ids())

    def test_prior_rules_do_not_apply_to_claim_submission(self):
        rendered = _xml()
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        self.assertNotIn("ECL-VR-187", result.cited_rule_ids())
        self.assertNotIn("ECL-VR-189", result.cited_rule_ids())

    def test_dha_register_is_immutable_on_reimport(self):
        original = BrvrRule.objects.get(ecl_vr_id="ECL-VR-014")
        BrvrRule.objects.filter(ecl_vr_id="ECL-VR-014").update(
            rule="TAMPERED — must not stick"
        )
        # Re-import must not rewrite the DHA row (even the tampered one stays,
        # proving the importer never mutates base rows after insert).
        stats = import_brvr_register()
        self.assertGreaterEqual(stats["skipped_immutable"], 1)
        refreshed = BrvrRule.objects.get(ecl_vr_id="ECL-VR-014")
        self.assertEqual(refreshed.rule, "TAMPERED — must not stick")
        self.assertFalse(original.local)

    def test_local_overlay_upserts_without_touching_dha(self):
        dha_text = BrvrRule.objects.get(ecl_vr_id="ECL-VR-016").rule
        import_brvr_register(
            [
                {
                    "ecl_vr_id": "ECL-VR-M001",
                    "object": "Claim",
                    "element": "ID",
                    "rule": "Local Medexa edit: claim id prefix.",
                    "transactions": ["Claim.Submission"],
                    "local": True,
                }
            ]
        )
        local = BrvrRule.objects.get(ecl_vr_id="ECL-VR-M001")
        self.assertTrue(local.local)
        import_brvr_register(
            [
                {
                    "ecl_vr_id": "ECL-VR-M001",
                    "object": "Claim",
                    "element": "ID",
                    "rule": "Updated local edit.",
                    "transactions": ["Claim.Submission"],
                    "local": True,
                }
            ]
        )
        local.refresh_from_db()
        self.assertEqual(local.rule, "Updated local edit.")
        self.assertEqual(BrvrRule.objects.get(ecl_vr_id="ECL-VR-016").rule, dha_text)

    def test_local_flag_copied_onto_findings(self):
        BrvrRule.objects.filter(ecl_vr_id="ECL-VR-017").update(local=True)
        rendered = _xml(diagnoses=[{"type": "Secondary", "code": "R05"}])
        result = validate_xml(
            rendered.xml_bytes,
            transaction_type=EclaimTransactionType.CLAIM_SUBMISSION,
            tpa_codes={"TPA-NC"},
        )
        finding = next(f for f in result.findings if f.ecl_vr_id == "ECL-VR-017")
        self.assertTrue(finding.local)

    def test_require_brvr_pass_blocks_invalid_payload(self):
        from apps.integrations.edch.brvr.gate import infer_transaction_type, require_brvr_pass
        from apps.integrations.edch.exceptions import EdchScrubBlockedError

        rendered = _xml()
        self.assertEqual(
            infer_transaction_type(rendered.xml_bytes),
            EclaimTransactionType.CLAIM_SUBMISSION,
        )
        self.assertTrue(require_brvr_pass(rendered.xml_bytes).passed)

        broken = _xml(diagnoses=[{"type": "Secondary", "code": "R05"}])
        with self.assertRaises(EdchScrubBlockedError) as ctx:
            require_brvr_pass(broken.xml_bytes)
        self.assertTrue(any(f["ecl_vr_id"] == "ECL-VR-017" for f in ctx.exception.findings))

"""Fixture integrity for the verified public baseline — no database required."""
from __future__ import annotations

from collections import Counter

from django.test import SimpleTestCase

from apps.common.enums import (
    RegulatoryAuthority,
    RegulatoryCategory,
    RuleLayerOutcome,
    RuleStatus,
    WorkflowStep,
)
from apps.rules.baseline import catalog_meta, load_json
from apps.rules.conditions import validate_condition

_REJECTED = {
    "REJECTED_DEMO",
    "PRIVATE_SOURCE_REQUIRED",
    "CONFLICTING_SOURCE",
}


class BaselineCatalogTests(SimpleTestCase):
    def test_catalog_meta(self):
        meta = catalog_meta()
        self.assertEqual(meta["version"], "1.0")
        self.assertTrue(meta["ruleset_version"])

    def test_rule_codes_unique_and_conditions_safe(self):
        rows = load_json("rules.json")
        codes = [row["code"] for row in rows]
        dupes = [code for code, n in Counter(codes).items() if n > 1]
        self.assertEqual(dupes, [])
        for row in rows:
            self.assertNotIn(row["baseline_status"], _REJECTED)
            self.assertIn(row["status"], RuleStatus.values)
            self.assertIn(row["workflow_step"], WorkflowStep.values)
            self.assertIn(row["outcome"], RuleLayerOutcome.values)
            validate_condition(row.get("condition") or "")

    def test_admission_codes_unique(self):
        rows = load_json("admission_rules.json")
        codes = [row["code"] for row in rows]
        self.assertEqual(len(codes), len(set(codes)))
        for row in rows:
            self.assertNotIn(row["baseline_status"], _REJECTED)
            self.assertIn(row["status"], RuleStatus.values)
            self.assertTrue(row["payer"])
            validate_condition(row.get("condition") or "")

    def test_regulatory_keys_and_enums(self):
        rows = load_json("regulatory_rules.json")
        keys = [row["key"] for row in rows]
        self.assertEqual(len(keys), len(set(keys)))
        for row in rows:
            self.assertIn(row["category"], RegulatoryCategory.values)
            self.assertIn(row["authority"], RegulatoryAuthority.values)
            self.assertFalse(row["custom"])

    def test_brvr_ids_unique_and_not_local(self):
        rows = load_json("brvr_rules.json")
        ids = [row["ecl_vr_id"] for row in rows]
        self.assertEqual(len(ids), len(set(ids)))
        for row in rows:
            self.assertEqual(row["baseline_status"], "HISTORICAL_TECH_BASELINE")
            self.assertFalse(row["local"])

    def test_expected_counts(self):
        self.assertEqual(len(load_json("rules.json")), 34)
        self.assertEqual(len(load_json("admission_rules.json")), 5)
        self.assertEqual(len(load_json("regulatory_rules.json")), 4)
        self.assertEqual(len(load_json("brvr_rules.json")), 15)

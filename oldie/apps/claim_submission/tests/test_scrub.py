"""
WP-72 — BRVR pre-submission scrub tests.

Only the three mock BrvrRule rows seeded by
apps/rules/migrations/0003_seed_mock_brvr_rules.py are checked — see
apps/claim_submission/MOCK-DATA-LEDGER.md item #2.
"""
from __future__ import annotations

from decimal import Decimal

from django.test import TestCase

from apps.claim_submission.models import ScrubFinding
from apps.claim_submission.scrub import MOCK_REGISTER_VERSION, run_scrub
from apps.claim_submission.serializers import serialize_scrub_result
from apps.claim_submission.services import assemble_claim_submission
from apps.claim_submission.tests._fixtures import make_approved_case, make_patient, make_payer, make_reviewer, make_tenant
from apps.common.tenancy import set_tenant_context


class ScrubTests(TestCase):
    def setUp(self):
        self.tenant = make_tenant("scrub-test")
        set_tenant_context(self.tenant.id)
        self.payer = make_payer("PAYER-SCRUB", "Scrub Test Payer")
        self.reviewer = make_reviewer(self.tenant, "scrub.reviewer@test.local")
        self.patient = make_patient(
            self.tenant, mrn="MRN-SCRUB-1", emirates_id="784-1990-2222222-1", full_name="Amina Al Suwaidi"
        )

    def test_scrub_passes_when_claim_is_clean(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-1",
            clinician_id="DHA-P-1234567",
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)

        result = run_scrub(submission, actor=self.reviewer)

        self.assertTrue(result["passed"])
        self.assertEqual(result["blockers"], [])
        self.assertEqual(result["registerVersion"], MOCK_REGISTER_VERSION)
        submission.refresh_from_db()
        self.assertEqual(submission.scrub_flags, 0)

    def test_scrub_flags_invalid_clinician_license_format(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-2",
            clinician_id="DR-CS-1",
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)

        result = run_scrub(submission, actor=self.reviewer)

        self.assertFalse(result["passed"])
        self.assertEqual(len(result["blockers"]), 1)
        finding = result["blockers"][0]
        self.assertEqual(finding["ruleId"], "ECL-VR-043")
        self.assertEqual(finding["field"], "Activity.Clinician")
        # Wire severity is uppercase per API Spec §5.7 p.61, distinct from
        # the DB's Title-case `scrub_severity` enum (LLD §3.3.7 p.34).
        self.assertEqual(finding["severity"], "BLOCKER")
        # message/requiredFix are verbatim from the real
        # `Mock BRVR Error Fixtures (WP-72).json` fixture, not paraphrased.
        self.assertEqual(finding["message"], "Clinician ID must be a valid DHA license format.")
        self.assertEqual(finding["requiredFix"], "Ensure Clinician ID matches format DHA-P-#######.")
        # Never echoed — a clinician licence id identifies a specific person
        # (API Spec §5.7 p.61: "never an identifier").
        self.assertIsNone(finding["value"])
        submission.refresh_from_db()
        self.assertEqual(submission.scrub_flags, 1)

    def test_scrub_flags_missing_principal_diagnosis(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-3",
            clinician_id="DHA-P-1234567",
            with_diagnosis=False,
        )
        # assemble_claim_submission itself blocks on "no diagnoses" before a
        # claim_submission row exists, so build one directly for this test —
        # BRVR ECL-VR-017 is about diagnosis *count*, a claim assembly-level
        # concern already covered by WP-71; this test exercises the check
        # function in isolation for a case with two Principal diagnoses.
        from apps.claims.models import Diagnosis, DictIcd10cm
        from apps.common.enums import DiagnosisType

        icd_code, _ = DictIcd10cm.objects.get_or_create(
            code="R51-SCRUB-3", defaults={"description": "Headache"}
        )
        Diagnosis.objects.create(
            tenant=self.tenant,
            case=case,
            encounter=case.encounter,
            code=icd_code,
            description="Headache",
            type=DiagnosisType.PRINCIPAL,
            is_primary=False,
            ordinal=1,
        )
        icd_code_2, _ = DictIcd10cm.objects.get_or_create(
            code="R51-SCRUB-3B", defaults={"description": "Migraine"}
        )
        Diagnosis.objects.create(
            tenant=self.tenant,
            case=case,
            encounter=case.encounter,
            code=icd_code_2,
            description="Migraine",
            type=DiagnosisType.PRINCIPAL,
            is_primary=True,
            ordinal=2,
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)

        result = run_scrub(submission, actor=self.reviewer)

        rule_ids = {b["ruleId"] for b in result["blockers"]}
        self.assertIn("ECL-VR-017", rule_ids)
        finding = next(b for b in result["blockers"] if b["ruleId"] == "ECL-VR-017")
        self.assertEqual(finding["message"], "A claim must have exactly one Principal Diagnosis.")
        self.assertEqual(finding["requiredFix"], "Ensure one diagnosis in the array has Type = 'Principal'.")
        self.assertEqual(finding["value"], "2")

    def test_scrub_flags_gross_less_than_patient_share_plus_net(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-4",
            clinician_id="DHA-P-1234567",
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)
        submission.patient_share_aed = Decimal("100.00")
        submission.gross_aed = Decimal("120.00")
        submission.net_aed = Decimal("150.00")
        submission.save(update_fields=["patient_share_aed", "gross_aed", "net_aed"])

        result = run_scrub(submission, actor=self.reviewer)

        rule_ids = {b["ruleId"] for b in result["blockers"]}
        self.assertIn("ECL-VR-014", rule_ids)
        finding = next(b for b in result["blockers"] if b["ruleId"] == "ECL-VR-014")
        self.assertEqual(finding["message"], "Gross amount must be greater than or equal to PatientShare + Net.")
        self.assertEqual(finding["requiredFix"], "Recalculate Activity amounts so Gross >= PatientShare + Net.")
        self.assertEqual(finding["value"], "120.00")

    def test_rescrub_replaces_prior_findings(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-5",
            clinician_id="DR-CS-1",
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)

        first = run_scrub(submission, actor=self.reviewer)
        self.assertFalse(first["passed"])

        line = case.service_lines.first()
        line.clinician_id = "DHA-P-1234567"
        line.save(update_fields=["clinician_id"])

        second = run_scrub(submission, actor=self.reviewer)
        self.assertTrue(second["passed"])
        submission.refresh_from_db()
        self.assertEqual(submission.scrub_flags, 0)
        self.assertEqual(ScrubFinding.objects.filter(claim_submission=submission).count(), 0)

    def test_serialize_scrub_result_reads_persisted_findings(self):
        case = make_approved_case(
            self.tenant,
            self.patient,
            self.payer,
            self.reviewer,
            case_ref="CASE-SCRUB-6",
            clinician_id="DR-CS-1",
        )
        submission = assemble_claim_submission(case, actor=self.reviewer)
        run_scrub(submission, actor=self.reviewer)

        result = serialize_scrub_result(submission)

        self.assertFalse(result["passed"])
        self.assertEqual(len(result["blockers"]), 1)
        self.assertEqual(result["blockers"][0]["severity"], "BLOCKER")
        # `value` has no `scrub_finding` DB column (LLD §3.3.7 p.34) so a
        # reconstruction from persisted rows can never recover it, only a
        # live run_scrub() result can — see serializers.py docstring.
        self.assertIsNone(result["blockers"][0]["value"])

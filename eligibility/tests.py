import json
from unittest.mock import patch

from rest_framework import status
from rest_framework.test import APITestCase

from .models import AgentDecision, AuditEvent


class EligibilityApiTests(APITestCase):
    endpoint = "/api/v1/eligibility/check/"

    def payload(self, scenario: str = "eligible") -> dict:
        return {
            "claim_id": f"CLM-{scenario.upper()}",
            "encounter_id": f"ENC-{scenario.upper()}",
            "patient": {
                "full_name": "Aisha Khan",
                "emirates_id": "784-1990-1234567-1",
                "date_of_birth": "1990-05-14",
            },
            "insurance": {
                "payer_id": "DAMAN",
                "member_id": "MEMBER-ELIGIBLE",
                "policy_number": "POL-ELIGIBLE-001",
            },
            "service": {
                "date_of_service": "2026-07-30",
                "procedure_category": "OUTPATIENT_CONSULTATION",
            },
            "mock_scenario": scenario,
        }

    def post_scenario(self, scenario: str):
        return self.client.post(self.endpoint, self.payload(scenario), format="json")

    def test_health_endpoint(self):
        response = self.client.get("/health/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], "ok")
        self.assertEqual(response.data["mode"], "mock")

    def test_mock_scenarios_endpoint(self):
        response = self.client.get("/api/v1/eligibility/mock-scenarios/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = {scenario["name"] for scenario in response.data["scenarios"]}
        self.assertEqual(
            names,
            {
                "eligible",
                "inactive_member",
                "expired_coverage",
                "procedure_not_covered",
                "demographic_mismatch",
                "multiple_records",
                "timeout",
                "payer_failure",
            },
        )

    def test_eligible_scenario(self):
        response = self.post_scenario("eligible")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["eligibility_decision"], "ELIGIBLE")
        self.assertEqual(response.data["claim_status"], "READY_FOR_PREAUTH")
        self.assertEqual(response.data["next_action"], "TRIGGER_PREAUTH")
        self.assertFalse(response.data["requires_human_review"])
        self.assertIsNone(response.data["retry"])
        self.assertEqual(len(response.data["checks"]), 4)
        self.assertTrue(
            all(check["status"] == "PASS" for check in response.data["checks"])
        )

    def test_eligible_response_has_coverage_dates_and_benefits(self):
        response = self.post_scenario("eligible")
        checks = {check["name"]: check for check in response.data["checks"]}
        self.assertEqual(
            checks["active_coverage"]["details"]["effective_from"], "2026-01-01"
        )
        self.assertEqual(
            checks["active_coverage"]["details"]["effective_to"], "2026-12-31"
        )
        self.assertTrue(
            checks["procedure_coverage"]["details"]["benefit_details"]["covered"]
        )

    def test_inactive_membership_is_not_eligible(self):
        response = self.post_scenario("inactive_member")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_failed_outcome(response)
        membership = self.get_check(response, "insurance_membership")
        self.assertEqual(membership["status"], "FAIL")
        self.assertEqual(membership["rule_code"], "INACTIVE_MEMBER")

    def test_expired_coverage_is_not_eligible(self):
        response = self.post_scenario("expired_coverage")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_failed_outcome(response)
        coverage = self.get_check(response, "active_coverage")
        self.assertEqual(coverage["status"], "FAIL")
        self.assertEqual(
            coverage["rule_code"], "COVERAGE_INACTIVE_ON_SERVICE_DATE"
        )

    def test_procedure_not_covered_is_not_eligible(self):
        response = self.post_scenario("procedure_not_covered")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_failed_outcome(response)
        procedure = self.get_check(response, "procedure_coverage")
        self.assertEqual(procedure["status"], "FAIL")
        self.assertEqual(
            procedure["rule_code"], "PROCEDURE_CATEGORY_NOT_COVERED"
        )

    def test_demographic_mismatch_requires_review(self):
        response = self.post_scenario("demographic_mismatch")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_review_outcome(response)
        match = self.get_check(response, "demographic_policy_match")
        self.assertEqual(match["status"], "REVIEW")
        self.assertEqual(match["details"]["mismatched_fields"], ["full_name"])

    def test_multiple_records_requires_review(self):
        response = self.post_scenario("multiple_records")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assert_review_outcome(response)
        membership = self.get_check(response, "insurance_membership")
        self.assertEqual(membership["rule_code"], "MULTIPLE_MEMBER_RECORDS")
        self.assertEqual(membership["details"]["record_count"], 2)

    def test_review_cases_do_not_progress_to_preauth(self):
        for scenario in ("demographic_mismatch", "multiple_records"):
            with self.subTest(scenario=scenario):
                response = self.post_scenario(scenario)
                self.assertNotEqual(response.data["claim_status"], "READY_FOR_PREAUTH")
                self.assertNotEqual(response.data["next_action"], "TRIGGER_PREAUTH")
        self.assertFalse(
            AuditEvent.objects.filter(new_status="READY_FOR_PREAUTH").exists()
        )

    def test_timeout_is_pending_with_retry_metadata(self):
        response = self.post_scenario("timeout")
        self.assertEqual(response.status_code, status.HTTP_504_GATEWAY_TIMEOUT)
        self.assert_pending_outcome(response, "PAYER_TIMEOUT")

    def test_payer_failure_is_pending_with_retry_metadata(self):
        response = self.post_scenario("payer_failure")
        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assert_pending_outcome(response, "PAYER_UNAVAILABLE")

    def test_missing_required_fields_returns_validation_error(self):
        response = self.client.post(
            self.endpoint, {"claim_id": "CLM-MISSING"}, format="json"
        )
        self.assert_validation_error(response)
        details = response.data["error"]["details"]
        self.assertIn("patient", details)
        self.assertIn("insurance", details)
        self.assertIn("service", details)

    def test_invalid_nested_input_returns_validation_error(self):
        payload = self.payload()
        payload["patient"] = "not-an-object"
        response = self.client.post(self.endpoint, payload, format="json")
        self.assert_validation_error(response)
        self.assertIn("patient", response.data["error"]["details"])

    def test_invalid_date_format_returns_validation_error(self):
        payload = self.payload()
        payload["service"]["date_of_service"] = "30/07/2026"
        response = self.client.post(self.endpoint, payload, format="json")
        self.assert_validation_error(response)
        self.assertIn("service", response.data["error"]["details"])

    def test_unsupported_mock_scenario_returns_validation_error(self):
        response = self.post_scenario("unknown_scenario")
        self.assert_validation_error(response)
        self.assertIn("mock_scenario", response.data["error"]["details"])

    def test_blank_values_return_validation_error(self):
        payload = self.payload()
        payload["patient"]["full_name"] = " "
        payload["insurance"]["member_id"] = ""
        response = self.client.post(self.endpoint, payload, format="json")
        self.assert_validation_error(response)
        details = response.data["error"]["details"]
        self.assertIn("patient", details)
        self.assertIn("insurance", details)

    def test_mock_scenario_defaults_to_eligible(self):
        payload = self.payload()
        payload.pop("mock_scenario")
        response = self.client.post(self.endpoint, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["eligibility_decision"], "ELIGIBLE")

    def test_agent_decision_is_persisted(self):
        response = self.post_scenario("eligible")
        decision = AgentDecision.objects.get()
        self.assertEqual(str(decision.request_id), response.data["request_id"])
        self.assertEqual(decision.claim_id, response.data["claim_id"])
        self.assertEqual(decision.encounter_id, response.data["encounter_id"])
        self.assertEqual(decision.decision, "ELIGIBLE")
        self.assertEqual(decision.resulting_claim_status, "READY_FOR_PREAUTH")
        self.assertEqual(decision.next_action, "TRIGGER_PREAUTH")
        self.assertEqual(len(decision.applied_rules), 4)

    def test_audit_event_is_persisted(self):
        response = self.post_scenario("expired_coverage")
        event = AuditEvent.objects.get()
        self.assertEqual(str(event.request_id), response.data["request_id"])
        self.assertEqual(event.claim_id, response.data["claim_id"])
        self.assertEqual(event.result, "NOT_ELIGIBLE")
        self.assertEqual(event.new_status, "ELIGIBILITY_FAILED")
        self.assertEqual(event.mock_scenario, "expired_coverage")

    def test_sensitive_patient_data_is_not_in_audit_metadata(self):
        payload = self.payload("eligible")
        self.client.post(self.endpoint, payload, format="json")
        metadata = json.dumps(AuditEvent.objects.get().sanitized_metadata)
        for sensitive_value in (
            payload["patient"]["full_name"],
            payload["patient"]["emirates_id"],
            payload["patient"]["date_of_birth"],
            payload["insurance"]["policy_number"],
            payload["insurance"]["member_id"],
        ):
            with self.subTest(sensitive_value=sensitive_value):
                self.assertNotIn(sensitive_value, metadata)

    def test_audit_lookup_filters_by_claim(self):
        first = self.payload("eligible")
        first["claim_id"] = "CLM-FIRST"
        second = self.payload("inactive_member")
        second["claim_id"] = "CLM-SECOND"
        self.client.post(self.endpoint, first, format="json")
        self.client.post(self.endpoint, second, format="json")

        response = self.client.get(
            "/api/v1/eligibility/audit-events/?claim_id=CLM-FIRST"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["claim_id"], "CLM-FIRST")

    def test_schema_and_swagger_endpoints_are_available(self):
        schema_response = self.client.get("/api/schema/")
        docs_response = self.client.get("/api/docs/")
        self.assertEqual(schema_response.status_code, status.HTTP_200_OK)
        self.assertEqual(docs_response.status_code, status.HTTP_200_OK)

    @patch(
        "eligibility.views.run_eligibility_check",
        side_effect=RuntimeError("secret internal failure details"),
    )
    def test_unexpected_errors_do_not_return_stack_traces(self, mocked_service):
        response = self.client.post(self.endpoint, self.payload(), format="json")
        self.assertEqual(
            response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR
        )
        serialized = json.dumps(response.data)
        self.assertEqual(response.data["error"]["code"], "INTERNAL_SERVER_ERROR")
        self.assertNotIn("secret internal failure details", serialized)
        self.assertNotIn("Traceback", serialized)
        mocked_service.assert_called_once()

    def assert_failed_outcome(self, response) -> None:
        self.assertEqual(response.data["eligibility_decision"], "NOT_ELIGIBLE")
        self.assertEqual(response.data["claim_status"], "ELIGIBILITY_FAILED")
        self.assertEqual(response.data["next_action"], "ROUTE_TO_WORK_QUEUE")
        self.assertFalse(response.data["requires_human_review"])

    def assert_review_outcome(self, response) -> None:
        self.assertEqual(response.data["eligibility_decision"], "NEEDS_REVIEW")
        self.assertEqual(
            response.data["claim_status"], "ELIGIBILITY_REVIEW_REQUIRED"
        )
        self.assertEqual(response.data["next_action"], "ROUTE_TO_WORK_QUEUE")
        self.assertTrue(response.data["requires_human_review"])

    def assert_pending_outcome(self, response, failure_code: str) -> None:
        self.assertEqual(response.data["eligibility_decision"], "PENDING")
        self.assertEqual(response.data["claim_status"], "ELIGIBILITY_PENDING")
        self.assertEqual(response.data["next_action"], "RETRY_ELIGIBILITY")
        self.assertFalse(response.data["requires_human_review"])
        self.assertEqual(response.data["failure_reasons"][0]["code"], failure_code)
        self.assertTrue(response.data["retry"]["scheduled"])
        self.assertEqual(
            response.data["retry"]["strategy"], "exponential_backoff"
        )
        self.assertEqual(response.data["retry"]["retry_after_seconds"], 60)

    def assert_validation_error(self, response) -> None:
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["error"]["code"], "VALIDATION_ERROR")

    @staticmethod
    def get_check(response, name: str) -> dict:
        return next(check for check in response.data["checks"] if check["name"] == name)

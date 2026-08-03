from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta
from typing import Any, Mapping

from .base import PayerAdapter, PayerEligibilityRecord, PayerResult


MOCK_SCENARIOS: dict[str, str] = {
    "eligible": "All four checks pass and the claim is ready for Pre-Authorization.",
    "inactive_member": "Insurance membership is inactive.",
    "expired_coverage": "Coverage is expired on the date of service.",
    "procedure_not_covered": "The requested procedure category is excluded.",
    "demographic_mismatch": "The payer demographic record does not match.",
    "multiple_records": "The payer returns multiple possible member records.",
    "timeout": "The payer lookup times out and retry metadata is returned.",
    "payer_failure": "The payer is unavailable and retry metadata is returned.",
}


class MockPayerAdapter(PayerAdapter):
    """Deterministic synthetic payer adapter for local review and tests."""

    def lookup(self, payload: Mapping[str, Any], request_id: str) -> PayerResult:
        scenario = str(payload.get("mock_scenario", "eligible"))
        reference_id = f"MOCK-PAYER-{request_id[:8].upper()}"

        if scenario == "timeout":
            return PayerResult(
                records=(),
                status="TIMEOUT",
                error_code="PAYER_TIMEOUT",
                error_message="The payer eligibility service did not respond in time.",
            )
        if scenario == "payer_failure":
            return PayerResult(
                records=(),
                status="FAILED",
                error_code="PAYER_UNAVAILABLE",
                error_message="The payer eligibility service is temporarily unavailable.",
            )

        service_date: date = payload["service"]["date_of_service"]
        base_record = self._record_from_request(payload, service_date)

        if scenario == "inactive_member":
            base_record = replace(base_record, membership_active=False)
        elif scenario == "expired_coverage":
            base_record = replace(
                base_record,
                coverage_effective_from=date(max(service_date.year - 1, 1), 1, 1),
                coverage_effective_to=service_date - timedelta(days=1),
            )
        elif scenario == "procedure_not_covered":
            base_record = replace(
                base_record,
                covered_procedure_categories=("EMERGENCY_CARE",),
                benefit_details={
                    "covered": False,
                    "reason": "Procedure category is excluded from the synthetic plan.",
                },
            )
        elif scenario == "demographic_mismatch":
            base_record = replace(base_record, full_name="Different Payer Record Name")
        elif scenario == "multiple_records":
            second_record = replace(
                base_record,
                full_name="Second Possible Payer Record",
                policy_number=f"{base_record.policy_number}-ALT",
            )
            return PayerResult(
                records=(base_record, second_record),
                reference_id=reference_id,
            )

        return PayerResult(records=(base_record,), reference_id=reference_id)

    @staticmethod
    def _record_from_request(
        payload: Mapping[str, Any], service_date: date
    ) -> PayerEligibilityRecord:
        patient = payload["patient"]
        insurance = payload["insurance"]
        procedure_category = payload["service"]["procedure_category"]
        return PayerEligibilityRecord(
            full_name=patient["full_name"],
            emirates_id=patient["emirates_id"],
            date_of_birth=patient["date_of_birth"],
            payer_id=insurance["payer_id"],
            member_id=insurance["member_id"],
            policy_number=insurance["policy_number"],
            membership_active=True,
            coverage_effective_from=date(service_date.year, 1, 1),
            coverage_effective_to=date(service_date.year, 12, 31),
            covered_procedure_categories=(procedure_category,),
            benefit_details={
                "plan_name": "Medexa Synthetic Gold",
                "covered": True,
                "coverage_percentage": 80,
                "copay_amount": 50,
                "currency": "AED",
            },
        )

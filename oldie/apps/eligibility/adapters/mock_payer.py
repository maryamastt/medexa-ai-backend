from dataclasses import replace
from datetime import timedelta
from typing import Any, Mapping

from .base import PayerAdapter, PayerEligibilityRecord, PayerResult


MOCK_SCENARIOS = {
    "eligible", "inactive_member", "expired_coverage", "procedure_not_covered",
    "demographic_mismatch", "multiple_records", "timeout", "payer_failure",
    "partial_demographics", "missing_benefit_value", "auth_required",
}


class MockPayerAdapter(PayerAdapter):
    """Deterministic, offline payer adapter used by tests and local QA."""

    def lookup(self, payload: Mapping[str, Any], request_id: str, scenario: str = "eligible") -> PayerResult:
        reference = f"MOCK-PAYER-{request_id[:8].upper()}"
        if scenario == "timeout":
            return PayerResult((), "TIMEOUT", reference, "PAYER_TIMEOUT", "The payer did not respond in time.")
        if scenario == "payer_failure":
            return PayerResult((), "FAILED", reference, "PAYER_UNAVAILABLE", "The payer is temporarily unavailable.")
        patient, insurance = payload["patient"], payload["insurance"]
        record = PayerEligibilityRecord(
            full_name=patient["full_name"], emirates_id=patient["emirates_id"],
            date_of_birth=patient.get("date_of_birth"), gender=patient.get("gender"),
            payer_id=str(insurance["payer_id"]), member_id=insurance["member_id"],
            policy_number=insurance.get("policy_number", ""),
            network_id=insurance.get("network_id", ""), membership_active=True,
            coverage_effective_from=insurance.get("effective_date"),
            coverage_effective_to=insurance.get("expiry_date"),
            covered_services=tuple(payload.get("services", ())),
            benefit_details={
                "covered": True, "copay_amount": 50, "coinsurance_percentage": 20,
                "deductible_amount": insurance.get("deductible_amount"),
                "deductible_remaining_amount": insurance.get("deductible_remaining_amount"),
                "annual_limit": 25000, "remaining_amount": 18000,
                "auth_required": False, "referral_required": insurance.get("referral_required"),
                "currency": "AED", "source_reference": "MOCK-BENEFIT-RULE",
            },
        )
        service_date = payload["date_of_service"]
        if scenario == "inactive_member":
            record = replace(record, membership_active=False)
        elif scenario == "expired_coverage":
            record = replace(record, coverage_effective_to=service_date - timedelta(days=1))
        elif scenario == "procedure_not_covered":
            record = replace(record, covered_services=(), benefit_details={**record.benefit_details, "covered": False})
        elif scenario == "demographic_mismatch":
            record = replace(record, full_name="Different Payer Record Name")
        elif scenario == "partial_demographics":
            record = replace(record, gender=None)
        elif scenario == "missing_benefit_value":
            record = replace(record, benefit_details={**record.benefit_details, "deductible_remaining_amount": None, "remaining_amount": None, "uncertain_fields": ["deductibleRemaining", "annualRemaining"]})
        elif scenario == "auth_required":
            record = replace(record, benefit_details={**record.benefit_details, "auth_required": True})
        elif scenario == "multiple_records":
            return PayerResult((record, replace(record, full_name="Second Possible Payer Record", policy_number=f"{record.policy_number}-ALT")), reference_id=reference)
        return PayerResult((record,), reference_id=reference)

from __future__ import annotations

from datetime import date
from typing import Any
import uuid

from django.db import transaction
from django.utils import timezone

from .adapters import MockPayerAdapter, PayerAdapter, PayerEligibilityRecord, PayerResult
from .models import AgentDecision, AuditEvent


CHECK_NAMES = (
    "insurance_membership",
    "active_coverage",
    "procedure_coverage",
    "demographic_policy_match",
)


def _check(
    name: str,
    status: str,
    rule_code: str | None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "name": name,
        "status": status,
        "rule_code": rule_code,
        "details": details or {},
    }


def _not_run(name: str, reason: str) -> dict[str, Any]:
    return _check(name, "NOT_RUN", None, {"reason": reason})


def _strict_equal(left: Any, right: Any) -> bool:
    if isinstance(left, date):
        left = left.isoformat()
    if isinstance(right, date):
        right = right.isoformat()
    return str(left).strip() == str(right).strip()


def _pending_response(
    payload: dict[str, Any],
    payer: PayerResult,
    request_id: str,
) -> dict[str, Any]:
    reason = payer.error_message or "The payer lookup could not be completed."
    return {
        "request_id": request_id,
        "claim_id": payload["claim_id"],
        "encounter_id": payload["encounter_id"],
        "eligibility_decision": "PENDING",
        "claim_status": "ELIGIBILITY_PENDING",
        "checks": [_not_run(name, reason) for name in CHECK_NAMES],
        "payer_reference_id": payer.reference_id,
        "failure_reasons": [
            {
                "code": payer.error_code or "PAYER_ERROR",
                "message": reason,
            }
        ],
        "requires_human_review": False,
        "next_action": "RETRY_ELIGIBILITY",
        "retry": {
            "scheduled": True,
            "strategy": "exponential_backoff",
            "attempt": 1,
            "max_attempts": 5,
            "retry_after_seconds": 60,
        },
        "processed_at": timezone.now().isoformat(),
    }


def _no_record_response(
    payload: dict[str, Any],
    payer: PayerResult,
    request_id: str,
) -> dict[str, Any]:
    reason = "No active payer membership record matched the supplied member ID."
    return {
        "request_id": request_id,
        "claim_id": payload["claim_id"],
        "encounter_id": payload["encounter_id"],
        "eligibility_decision": "NOT_ELIGIBLE",
        "claim_status": "ELIGIBILITY_FAILED",
        "checks": [
            _check(
                "insurance_membership",
                "FAIL",
                "MEMBER_NOT_FOUND",
                {"message": reason},
            ),
            *[_not_run(name, reason) for name in CHECK_NAMES[1:]],
        ],
        "payer_reference_id": payer.reference_id,
        "failure_reasons": [
            {
                "code": "MEMBER_NOT_FOUND",
                "message": reason,
                "check": "insurance_membership",
            }
        ],
        "requires_human_review": False,
        "next_action": "ROUTE_TO_WORK_QUEUE",
        "retry": None,
        "processed_at": timezone.now().isoformat(),
    }


def _multiple_record_response(
    payload: dict[str, Any],
    payer: PayerResult,
    request_id: str,
) -> dict[str, Any]:
    reason = "The payer returned multiple possible membership records."
    return {
        "request_id": request_id,
        "claim_id": payload["claim_id"],
        "encounter_id": payload["encounter_id"],
        "eligibility_decision": "NEEDS_REVIEW",
        "claim_status": "ELIGIBILITY_REVIEW_REQUIRED",
        "checks": [
            _check(
                "insurance_membership",
                "REVIEW",
                "MULTIPLE_MEMBER_RECORDS",
                {"record_count": len(payer.records)},
            ),
            _not_run("active_coverage", reason),
            _not_run("procedure_coverage", reason),
            _check(
                "demographic_policy_match",
                "REVIEW",
                "AMBIGUOUS_PATIENT_MATCH",
                {"mismatched_fields": [], "record_count": len(payer.records)},
            ),
        ],
        "payer_reference_id": payer.reference_id,
        "failure_reasons": [
            {
                "code": "MULTIPLE_MEMBER_RECORDS",
                "message": reason,
                "check": "insurance_membership",
            }
        ],
        "requires_human_review": True,
        "next_action": "ROUTE_TO_WORK_QUEUE",
        "retry": None,
        "processed_at": timezone.now().isoformat(),
    }


def _evaluate_record(
    payload: dict[str, Any],
    record: PayerEligibilityRecord,
    payer_reference_id: str,
    request_id: str,
) -> dict[str, Any]:
    patient = payload["patient"]
    insurance = payload["insurance"]
    service = payload["service"]
    service_date: date = service["date_of_service"]

    membership_pass = record.membership_active
    membership_check = _check(
        "insurance_membership",
        "PASS" if membership_pass else "FAIL",
        "ACTIVE_MEMBER" if membership_pass else "INACTIVE_MEMBER",
        {"membership_active": membership_pass},
    )

    coverage_pass = (
        record.coverage_effective_from
        <= service_date
        <= record.coverage_effective_to
    )
    coverage_check = _check(
        "active_coverage",
        "PASS" if coverage_pass else "FAIL",
        (
            "COVERAGE_ACTIVE_ON_SERVICE_DATE"
            if coverage_pass
            else "COVERAGE_INACTIVE_ON_SERVICE_DATE"
        ),
        {
            "effective_from": record.coverage_effective_from.isoformat(),
            "effective_to": record.coverage_effective_to.isoformat(),
        },
    )

    procedure_category = service["procedure_category"]
    procedure_pass = procedure_category in record.covered_procedure_categories
    procedure_check = _check(
        "procedure_coverage",
        "PASS" if procedure_pass else "FAIL",
        (
            "PROCEDURE_CATEGORY_COVERED"
            if procedure_pass
            else "PROCEDURE_CATEGORY_NOT_COVERED"
        ),
        {
            "benefit_details": record.benefit_details,
        },
    )

    field_matches = {
        "full_name": _strict_equal(patient["full_name"], record.full_name),
        "emirates_id": _strict_equal(patient["emirates_id"], record.emirates_id),
        "policy_number": _strict_equal(
            insurance["policy_number"], record.policy_number
        ),
        "date_of_birth": _strict_equal(
            patient["date_of_birth"], record.date_of_birth
        ),
    }
    mismatched_fields = [
        field_name for field_name, matched in field_matches.items() if not matched
    ]
    demographics_pass = not mismatched_fields
    demographic_check = _check(
        "demographic_policy_match",
        "PASS" if demographics_pass else "REVIEW",
        "PATIENT_POLICY_MATCH" if demographics_pass else "PATIENT_POLICY_MISMATCH",
        {"mismatched_fields": mismatched_fields},
    )

    checks = [
        membership_check,
        coverage_check,
        procedure_check,
        demographic_check,
    ]
    if not demographics_pass:
        decision = "NEEDS_REVIEW"
        claim_status = "ELIGIBILITY_REVIEW_REQUIRED"
        requires_human_review = True
        next_action = "ROUTE_TO_WORK_QUEUE"
    elif membership_pass and coverage_pass and procedure_pass:
        decision = "ELIGIBLE"
        claim_status = "READY_FOR_PREAUTH"
        requires_human_review = False
        next_action = "TRIGGER_PREAUTH"
    else:
        decision = "NOT_ELIGIBLE"
        claim_status = "ELIGIBILITY_FAILED"
        requires_human_review = False
        next_action = "ROUTE_TO_WORK_QUEUE"

    failure_reasons = [
        {
            "code": check["rule_code"],
            "message": _failure_message(check["rule_code"]),
            "check": check["name"],
        }
        for check in checks
        if check["status"] in {"FAIL", "REVIEW"}
    ]

    return {
        "request_id": request_id,
        "claim_id": payload["claim_id"],
        "encounter_id": payload["encounter_id"],
        "eligibility_decision": decision,
        "claim_status": claim_status,
        "checks": checks,
        "payer_reference_id": payer_reference_id,
        "failure_reasons": failure_reasons,
        "requires_human_review": requires_human_review,
        "next_action": next_action,
        "retry": None,
        "processed_at": timezone.now().isoformat(),
    }


def _failure_message(rule_code: str | None) -> str:
    return {
        "INACTIVE_MEMBER": "Insurance membership is inactive.",
        "COVERAGE_INACTIVE_ON_SERVICE_DATE": (
            "Coverage is not active on the date of service."
        ),
        "PROCEDURE_CATEGORY_NOT_COVERED": (
            "The requested procedure category is not covered by the plan."
        ),
        "PATIENT_POLICY_MISMATCH": (
            "Patient demographic or policy data requires human review."
        ),
    }.get(rule_code, "The eligibility rule did not pass.")


def _evaluate(
    payload: dict[str, Any],
    payer: PayerResult,
    request_id: str,
) -> dict[str, Any]:
    if payer.status != "SUCCESS":
        return _pending_response(payload, payer, request_id)
    if not payer.records:
        return _no_record_response(payload, payer, request_id)
    if len(payer.records) > 1:
        return _multiple_record_response(payload, payer, request_id)
    return _evaluate_record(
        payload,
        payer.records[0],
        payer.reference_id,
        request_id,
    )


@transaction.atomic
def run_eligibility_check(
    payload: dict[str, Any],
    adapter: PayerAdapter | None = None,
) -> dict[str, Any]:
    """Execute the four checks and persist only sanitized decision/audit data."""
    request_id = str(uuid.uuid4())
    payer_adapter = adapter or MockPayerAdapter()
    payer_result = payer_adapter.lookup(payload, request_id)
    response = _evaluate(payload, payer_result, request_id)

    applied_rules = [
        {
            "name": check["name"],
            "status": check["status"],
            "rule_code": check["rule_code"],
        }
        for check in response["checks"]
    ]
    AgentDecision.objects.create(
        request_id=request_id,
        claim_id=payload["claim_id"],
        encounter_id=payload["encounter_id"],
        decision=response["eligibility_decision"],
        resulting_claim_status=response["claim_status"],
        applied_rules=applied_rules,
        requires_human_review=response["requires_human_review"],
        next_action=response["next_action"],
    )

    AuditEvent.objects.create(
        event_type="ELIGIBILITY_CHECK_COMPLETED",
        request_id=request_id,
        claim_id=payload["claim_id"],
        encounter_id=payload["encounter_id"],
        previous_status="UNKNOWN",
        new_status=response["claim_status"],
        result=response["eligibility_decision"],
        mock_scenario=payload["mock_scenario"],
        sanitized_metadata={
            "payer_reference_id": response["payer_reference_id"],
            "next_action": response["next_action"],
            "applied_rules": applied_rules,
            "failure_codes": [
                reason["code"] for reason in response["failure_reasons"]
            ],
            "retry": response["retry"],
        },
    )
    return response

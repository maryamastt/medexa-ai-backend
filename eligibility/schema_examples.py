from copy import deepcopy

from drf_spectacular.utils import OpenApiExample


BASE_REQUEST = {
    "claim_id": "CLM-1001",
    "encounter_id": "ENC-1001",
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
    "mock_scenario": "eligible",
}


def _request_example(name: str, scenario: str) -> OpenApiExample:
    value = deepcopy(BASE_REQUEST)
    value["claim_id"] = f"CLM-{scenario.upper().replace('_', '-')}"
    value["encounter_id"] = f"ENC-{scenario.upper().replace('_', '-')}"
    value["mock_scenario"] = scenario
    return OpenApiExample(name, value=value, request_only=True)


def _response_example(
    name: str,
    *,
    decision: str,
    claim_status: str,
    next_action: str,
    status_code: str,
    requires_review: bool = False,
    rule_code: str = "ACTIVE_MEMBER",
    check_status: str = "PASS",
    retry: dict | None = None,
) -> OpenApiExample:
    value = {
        "request_id": "123e4567-e89b-12d3-a456-426614174000",
        "claim_id": "CLM-1001",
        "encounter_id": "ENC-1001",
        "eligibility_decision": decision,
        "claim_status": claim_status,
        "checks": [
            {
                "name": "insurance_membership",
                "status": check_status,
                "rule_code": rule_code,
                "details": {},
            }
        ],
        "payer_reference_id": "MOCK-PAYER-123E4567",
        "failure_reasons": (
            []
            if check_status == "PASS"
            else [{"code": rule_code, "message": "Synthetic scenario outcome."}]
        ),
        "requires_human_review": requires_review,
        "next_action": next_action,
        "retry": retry,
        "processed_at": "2026-07-30T12:00:00Z",
    }
    return OpenApiExample(
        name,
        value=value,
        response_only=True,
        status_codes=[status_code],
    )


REQUEST_EXAMPLES = [
    _request_example("Eligible request", "eligible"),
    _request_example("Inactive membership request", "inactive_member"),
    _request_example("Expired coverage request", "expired_coverage"),
    _request_example("Procedure not covered request", "procedure_not_covered"),
    _request_example("Demographic mismatch request", "demographic_mismatch"),
    _request_example("Multiple records request", "multiple_records"),
    _request_example("Payer timeout request", "timeout"),
    _request_example("Payer failure request", "payer_failure"),
]

RESPONSE_EXAMPLES = [
    _response_example(
        "Eligible response",
        decision="ELIGIBLE",
        claim_status="READY_FOR_PREAUTH",
        next_action="TRIGGER_PREAUTH",
        status_code="200",
    ),
    _response_example(
        "Inactive membership response",
        decision="NOT_ELIGIBLE",
        claim_status="ELIGIBILITY_FAILED",
        next_action="ROUTE_TO_WORK_QUEUE",
        status_code="200",
        rule_code="INACTIVE_MEMBER",
        check_status="FAIL",
    ),
    _response_example(
        "Expired coverage response",
        decision="NOT_ELIGIBLE",
        claim_status="ELIGIBILITY_FAILED",
        next_action="ROUTE_TO_WORK_QUEUE",
        status_code="200",
        rule_code="COVERAGE_INACTIVE_ON_SERVICE_DATE",
        check_status="FAIL",
    ),
    _response_example(
        "Procedure not covered response",
        decision="NOT_ELIGIBLE",
        claim_status="ELIGIBILITY_FAILED",
        next_action="ROUTE_TO_WORK_QUEUE",
        status_code="200",
        rule_code="PROCEDURE_CATEGORY_NOT_COVERED",
        check_status="FAIL",
    ),
    _response_example(
        "Demographic mismatch response",
        decision="NEEDS_REVIEW",
        claim_status="ELIGIBILITY_REVIEW_REQUIRED",
        next_action="ROUTE_TO_WORK_QUEUE",
        status_code="200",
        requires_review=True,
        rule_code="PATIENT_POLICY_MISMATCH",
        check_status="REVIEW",
    ),
    _response_example(
        "Multiple payer records response",
        decision="NEEDS_REVIEW",
        claim_status="ELIGIBILITY_REVIEW_REQUIRED",
        next_action="ROUTE_TO_WORK_QUEUE",
        status_code="200",
        requires_review=True,
        rule_code="MULTIPLE_MEMBER_RECORDS",
        check_status="REVIEW",
    ),
    _response_example(
        "Payer timeout response",
        decision="PENDING",
        claim_status="ELIGIBILITY_PENDING",
        next_action="RETRY_ELIGIBILITY",
        status_code="504",
        rule_code="PAYER_TIMEOUT",
        check_status="NOT_RUN",
        retry={
            "scheduled": True,
            "strategy": "exponential_backoff",
            "attempt": 1,
            "max_attempts": 5,
            "retry_after_seconds": 60,
        },
    ),
    _response_example(
        "Payer failure response",
        decision="PENDING",
        claim_status="ELIGIBILITY_PENDING",
        next_action="RETRY_ELIGIBILITY",
        status_code="503",
        rule_code="PAYER_UNAVAILABLE",
        check_status="NOT_RUN",
        retry={
            "scheduled": True,
            "strategy": "exponential_backoff",
            "attempt": 1,
            "max_attempts": 5,
            "retry_after_seconds": 60,
        },
    ),
    OpenApiExample(
        "Missing required fields",
        value={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "The request payload is invalid.",
                "details": {
                    "patient": ["This field is required."],
                    "insurance": ["This field is required."],
                    "service": ["This field is required."],
                },
            }
        },
        response_only=True,
        status_codes=["400"],
    ),
    OpenApiExample(
        "Invalid date format",
        value={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "The request payload is invalid.",
                "details": {
                    "service": {
                        "date_of_service": [
                            "Date has wrong format. Use one of these formats instead: YYYY-MM-DD."
                        ]
                    }
                },
            }
        },
        response_only=True,
        status_codes=["400"],
    ),
    OpenApiExample(
        "Unsupported mock scenario",
        value={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "The request payload is invalid.",
                "details": {
                    "mock_scenario": [
                        "\"unknown\" is not a valid choice."
                    ]
                },
            }
        },
        response_only=True,
        status_codes=["400"],
    ),
]

ELIGIBILITY_EXAMPLES = REQUEST_EXAMPLES + RESPONSE_EXAMPLES

from apps.common.enums import EligibilityCheckType, EligibilityItemResult, EligibilityOutcome, VisitType

OUTCOME_TO_API = {
    EligibilityOutcome.ELIGIBLE: "ELIGIBLE",
    EligibilityOutcome.NOT_ELIGIBLE: "NOT_ELIGIBLE",
    EligibilityOutcome.AMBIGUOUS: "AMBIGUOUS",
    EligibilityOutcome.PENDING: "PENDING",
    EligibilityOutcome.BYPASSED: "BYPASSED",
}
API_TO_OUTCOME = {value: key for key, value in OUTCOME_TO_API.items()}
CHECK_TO_API = {
    EligibilityCheckType.MEMBERSHIP: "MEMBERSHIP_ACTIVE",
    EligibilityCheckType.COVERAGE_VALIDITY: "COVERAGE_VALID_ON_SERVICE_DATE",
    EligibilityCheckType.DEMOGRAPHIC_MATCH: "DEMOGRAPHIC_MATCH",
    EligibilityCheckType.PROCEDURE_COVERAGE: "PROCEDURE_COVERED",
}
API_TO_CHECK = {value: key for key, value in CHECK_TO_API.items()}
RESULT_TO_API = {
    EligibilityItemResult.PASS: "PASS",
    EligibilityItemResult.FAIL: "FAIL",
    EligibilityItemResult.AMBIGUOUS: "AMBIGUOUS",
    EligibilityItemResult.PENDING: "PENDING",
}
API_TO_RESULT = {value: key for key, value in RESULT_TO_API.items()}
VISIT_TYPE_TO_API = {
    VisitType.SCHEDULED: "SCHEDULED",
    VisitType.WALK_IN: "WALK_IN",
    VisitType.EMERGENCY: "EMERGENCY",
    VisitType.REFERRAL: "REFERRAL",
}
API_TO_VISIT_TYPE = {value: key for key, value in VISIT_TYPE_TO_API.items()}


def outcome_api(value):
    return OUTCOME_TO_API.get(value, str(value).upper())


def can_proceed(value):
    return value in {EligibilityOutcome.ELIGIBLE, EligibilityOutcome.BYPASSED}

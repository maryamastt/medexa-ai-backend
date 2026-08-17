from rest_framework.exceptions import APIException
from apps.eligibility.contracts import can_proceed, outcome_api


class EligibilityGateError(APIException):
    status_code = 422
    default_code = "ELIGIBILITY_NOT_VERIFIED"

    def __init__(self, visit=None, message="Eligibility is not verified for this Visit."):
        current = None
        if visit is not None:
            current = visit.eligibility_checks.filter(is_current=True).order_by("-created_at").first()
        self.detail = {"error": {
            "code": self.default_code, "message": message,
            "currentState": outcome_api(getattr(visit, "eligibility_state", "Pending")),
            "payerStatedReason": getattr(current, "payer_stated_reason", None),
        }}


def assert_eligibility_verified(visit):
    if visit is None:
        raise EligibilityGateError(message="A verified Visit is required for downstream progression.")
    if not can_proceed(visit.eligibility_state):
        raise EligibilityGateError(visit)
    return visit


def assert_case_eligibility_verified(case):
    return assert_eligibility_verified(getattr(case, "visit", None))

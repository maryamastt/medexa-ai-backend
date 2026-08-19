"""Eligibility-facing validation for the curated CPT subset."""

from dataclasses import dataclass
import re


@dataclass(frozen=True, slots=True)
class RequestedService:
    cpt_code: str
    description: str
    benefit_category: str


CPT_REFERENCE = {
    "72148": ("MRI lumbar spine without contrast", "Radiology"),
    "70450": ("CT head or brain without contrast", "Radiology"),
    "97110": ("Therapeutic exercises", "Medicine"),
    "99213": ("Established patient outpatient visit", "Evaluation and Management"),
    "99214": ("Established patient outpatient visit, moderate complexity", "Evaluation and Management"),
    "20610": ("Major joint or bursa aspiration/injection", "Musculoskeletal System"),
}
_CPT_INPUT = re.compile(r"^\s*(?P<code>\d{5})(?:\s*[-–—]\s*(?P<description>.+))?\s*$")


class RequestedServiceValidationError(ValueError):
    pass


def parse_requested_service(value: str) -> RequestedService:
    match = _CPT_INPUT.fullmatch(value or "")
    if match is None:
        raise RequestedServiceValidationError(
            "Service Type must contain a five-digit CPT code, optionally followed by a description."
        )
    code = match.group("code")
    reference = CPT_REFERENCE.get(code)
    if reference is None:
        raise RequestedServiceValidationError(
            "Service Type is not present in the configured CPT reference dictionary."
        )
    description, category = reference
    return RequestedService(code, (match.group("description") or "").strip() or description, category)

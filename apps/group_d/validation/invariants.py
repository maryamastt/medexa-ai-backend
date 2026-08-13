"""
Resource-specific invariant checks (WP-41) that don't fit the generic
terminology/reference shapes — e.g. "Patient must carry at least one
identifying identifier". Each invariant is a plain callable
`(resource: dict) -> list[FieldError]` registered against a resource type in
apps/group_d/validation/bootstrap.py, kept alongside (not inside) the JSON
profile because JSON can't carry executable logic.
"""
from __future__ import annotations

from apps.group_d.validation.errors import FieldError


def patient_has_identifying_identifier(resource: dict) -> list[FieldError]:
    """WP-32: a Patient must be identifiable by at least Emirates ID or MRN."""
    from apps.group_d.constants.identifier_systems import EMIRATES_ID, MRN

    identifying_systems = {EMIRATES_ID, MRN}
    identifiers = resource.get("identifier", [])
    systems_present = {i.get("system") for i in identifiers if i.get("value")}
    if not (systems_present & identifying_systems):
        return [
            FieldError(
                path="identifier",
                message=(
                    "Patient must carry at least one of Emirates ID or MRN "
                    "as a valued identifier."
                ),
                code="pat-1",
            )
        ]
    return []


def patient_identifiers_are_unique_by_system(resource: dict) -> list[FieldError]:
    """A given identifier system must not appear more than once."""
    identifiers = resource.get("identifier", [])
    seen: set[str] = set()
    errors: list[FieldError] = []
    for ident in identifiers:
        system = ident.get("system")
        if system is None:
            continue
        if system in seen:
            errors.append(
                FieldError(
                    path="identifier",
                    message=f"Duplicate identifier system '{system}'.",
                    code="pat-2",
                )
            )
        seen.add(system)
    return errors


def coverage_has_member_identifier(resource: dict) -> list[FieldError]:
    """WP-33: Coverage must carry a valued member-id identifier."""
    from apps.group_d.constants.identifier_systems import MEMBER_ID

    identifiers = resource.get("identifier", [])
    has_member_id = any(
        i.get("system") == MEMBER_ID and i.get("value") for i in identifiers
    )
    if not has_member_id:
        return [
            FieldError(
                path="identifier",
                message="Coverage must carry a valued member-id identifier.",
                code="cov-1",
            )
        ]
    return []


def coverage_has_payor(resource: dict) -> list[FieldError]:
    """WP-33: Coverage must reference at least one payor."""
    payors = resource.get("payor", [])
    if not payors:
        return [
            FieldError(
                path="payor",
                message="Coverage must reference at least one payor.",
                code="cov-2",
            )
        ]
    return []


def condition_code_has_icd10cm_coding(resource: dict) -> list[FieldError]:
    """WP-37: Condition.code must carry at least one ICD-10-CM coding."""
    from apps.group_d.constants.code_systems import ICD10_CM

    codings = (resource.get("code") or {}).get("coding", [])
    if not any(c.get("system") == ICD10_CM and c.get("code") for c in codings):
        return [
            FieldError(
                path="code",
                message="Condition.code must carry at least one coding on the ICD-10-CM system.",
                code="cond-1",
            )
        ]
    return []


def condition_category_is_encounter_diagnosis(resource: dict) -> list[FieldError]:
    """WP-37: Condition.category must include 'encounter-diagnosis'."""
    categories = resource.get("category", [])
    codes = {c.get("code") for cat in categories for c in cat.get("coding", [])}
    if "encounter-diagnosis" not in codes:
        return [
            FieldError(
                path="category",
                message="Condition.category must include 'encounter-diagnosis'.",
                code="cond-2",
            )
        ]
    return []


def procedure_code_has_coding(resource: dict) -> list[FieldError]:
    """WP-37: Procedure.code must carry at least one coding."""
    codings = (resource.get("code") or {}).get("coding", [])
    if not any(c.get("code") for c in codings):
        return [
            FieldError(
                path="code",
                message="Procedure.code must carry at least one coding.",
                code="proc-1",
            )
        ]
    return []


def claim_has_focal_insurance(resource: dict) -> list[FieldError]:
    """WP-35: Claim.insurance must contain exactly one focal Coverage reference."""
    insurance = resource.get("insurance", [])
    focal_entries = [
        i
        for i in insurance
        if i.get("focal") and ((i.get("coverage") or {}).get("reference") or (i.get("coverage") or {}).get("identifier"))
    ]
    if len(focal_entries) != 1:
        return [
            FieldError(
                path="insurance",
                message="Claim.insurance must contain exactly one focal Coverage reference.",
                code="claim-1",
            )
        ]
    return []


def claim_has_diagnosis(resource: dict) -> list[FieldError]:
    """WP-35: Claim must reference at least one diagnosis."""
    if not resource.get("diagnosis"):
        return [
            FieldError(
                path="diagnosis",
                message="Claim must reference at least one diagnosis.",
                code="claim-2",
            )
        ]
    return []


def claim_has_item(resource: dict) -> list[FieldError]:
    """WP-35: Claim must contain at least one line item."""
    if not resource.get("item"):
        return [
            FieldError(
                path="item",
                message="Claim must contain at least one line item.",
                code="claim-3",
            )
        ]
    return []


def audit_event_has_agent(resource: dict) -> list[FieldError]:
    """WP-39: AuditEvent must carry at least one agent."""
    if not resource.get("agent"):
        return [
            FieldError(
                path="agent",
                message="AuditEvent must carry at least one agent.",
                code="audit-1",
            )
        ]
    return []


def provenance_has_target(resource: dict) -> list[FieldError]:
    """WP-40: Provenance must have at least one target."""
    if not resource.get("target"):
        return [
            FieldError(
                path="target",
                message="Provenance must have at least one target.",
                code="prov-1",
            )
        ]
    return []


def provenance_has_agent(resource: dict) -> list[FieldError]:
    """WP-40: Provenance must carry at least one agent."""
    if not resource.get("agent"):
        return [
            FieldError(
                path="agent",
                message="Provenance must carry at least one agent.",
                code="prov-2",
            )
        ]
    return []

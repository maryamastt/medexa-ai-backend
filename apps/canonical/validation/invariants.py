"""Named invariants for WP-41 (Patient, Claim diagnosis, Encounter)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Mapping

from apps.canonical.constants import (
    CODE_DOMAIN_RULE,
    CODE_INVALID_CODE,
    EMIRATES_ID_SYSTEM,
    TERMINOLOGY_SYSTEMS,
)
from apps.canonical.errors import Issue
from apps.canonical.identifiers import EMIRATES_ID_RE, normalize_emirates_id
from apps.canonical.ports import TerminologyService

Invariant = Callable[[Mapping[str, Any], TerminologyService | None], list[Issue]]


def invariant_emirates_id_format(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    if resource.get("resourceType") != "Patient":
        return []
    issues: list[Issue] = []
    for index, ident in enumerate(resource.get("identifier") or []):
        if not isinstance(ident, Mapping):
            issues.append(Issue(path=f"identifier[{index}]", issue="invalid_type"))
            continue
        if ident.get("system") != EMIRATES_ID_SYSTEM:
            continue
        normalized = normalize_emirates_id(str(ident.get("value") or ""))
        if not EMIRATES_ID_RE.match(normalized):
            issues.append(
                Issue(
                    path=f"identifier[{index}].value",
                    issue="format",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            )
    return issues


def invariant_terminology(
    resource: Mapping[str, Any],
    terms: TerminologyService | None = None,
) -> list[Issue]:
    if terms is None:
        return []
    issues: list[Issue] = []

    def walk(node: Any, path: str) -> None:
        if isinstance(node, Mapping):
            system, code = node.get("system"), node.get("code")
            if (
                isinstance(system, str)
                and isinstance(code, str)
                and system in TERMINOLOGY_SYSTEMS
            ):
                if not terms.is_bound(system, code):
                    issues.append(
                        Issue(
                            path=path or "code",
                            issue="unknown_code",
                            code=CODE_INVALID_CODE,
                            value=code,
                            http_status=422,
                        )
                    )
            for key, child in node.items():
                walk(child, f"{path}.{key}" if path else key)
        elif isinstance(node, list):
            for i, child in enumerate(node):
                walk(child, f"{path}[{i}]")

    walk(resource, "")
    return issues


def _is_principal(row: Mapping[str, Any]) -> bool:
    typ = row.get("type")
    if isinstance(typ, str) and typ.lower() in {"principal", "principlediagnosis"}:
        return True
    return False


def invariant_one_principal_diagnosis(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """Claim.diagnosis[] with type Principal (Slice D) — not Encounter.diagnosis refs."""
    diagnoses = resource.get("diagnosis")
    if not isinstance(diagnoses, list) or not diagnoses:
        return []
    # Encounter.diagnosis is a list of {condition: {reference}} — skip those
    if diagnoses and isinstance(diagnoses[0], Mapping) and "condition" in diagnoses[0]:
        return []
    count = sum(
        1 for row in diagnoses if isinstance(row, Mapping) and _is_principal(row)
    )
    if count == 1:
        return []
    return [
        Issue(
            path="diagnosis",
            issue="one_principal_required" if count else "principal_required",
            code=CODE_DOMAIN_RULE,
            http_status=422,
        )
    ]


def invariant_encounter_shape(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    if resource.get("resourceType") != "Encounter":
        return []
    issues: list[Issue] = []
    if not (resource.get("subject") or {}).get("reference"):
        issues.append(
            Issue(
                path="subject",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        )
    if not (resource.get("period") or {}).get("start"):
        issues.append(
            Issue(
                path="period.start",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        )
    facility = (resource.get("serviceProvider") or {}).get("identifier") or {}
    if not facility.get("value"):
        issues.append(
            Issue(
                path="serviceProvider",
                issue="facility_required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        )
    return issues


def invariant_encounter_one_principal(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """If the visit already has Condition resources, exactly one Principal."""
    if resource.get("resourceType") != "Encounter":
        return []
    contained = resource.get("contained") or []
    conditions = [
        c
        for c in contained
        if isinstance(c, Mapping) and c.get("resourceType") == "Condition"
    ]
    if not conditions:
        return []
    principals = 0
    for cond in conditions:
        for cat in cond.get("category") or []:
            if not isinstance(cat, Mapping):
                continue
            for coding in cat.get("coding") or []:
                if str(coding.get("code", "")).lower() == "principal":
                    principals += 1
    if principals == 1:
        return []
    return [
        Issue(
            path="contained[Condition]",
            issue="one_principal_required" if principals else "principal_required",
            code=CODE_DOMAIN_RULE,
            http_status=422,
        )
    ]


def invariant_claim_amounts(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    if resource.get("resourceType") != "Claim":
        return []

    def _money(suffix: str) -> float | None:
        for ext in resource.get("extension") or []:
            if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith(suffix):
                try:
                    return float(ext.get("valueString"))
                except (TypeError, ValueError):
                    return None
        return None

    gross = _money("gross-aed")
    share = _money("patient-share-aed")
    net = _money("net-aed")
    if gross is None or share is None or net is None:
        return []  # optional until amounts are supplied
    # Allow tiny float noise
    if gross + 0.001 < (share + net):
        return [
            Issue(
                path="extension[gross/patientShare/net]",
                issue="gross_lt_share_plus_net",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    return []


def invariant_claim_use(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    if resource.get("resourceType") != "Claim":
        return []
    use = str(resource.get("use") or "").lower()
    if use in {"preauthorization", "claim"}:
        return []
    return [
        Issue(
            path="use",
            issue="must_be_preauthorization_or_claim",
            code=CODE_DOMAIN_RULE,
            http_status=422,
        )
    ]


def invariant_eligibility_response_shape(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """WP-34: Response must name visit + outcome (maps to eligibility_check)."""
    if resource.get("resourceType") != "CoverageEligibilityResponse":
        return []
    issues: list[Issue] = []
    visit = None
    for ext in resource.get("extension") or []:
        if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith("visit-id"):
            visit = ext.get("valueString")
    if not visit:
        issues.append(
            Issue(
                path="extension[visit-id]",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        )
    outcome = None
    for ext in resource.get("extension") or []:
        if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith(
            "eligibility-outcome"
        ):
            outcome = ext.get("valueString")
    if not outcome and not resource.get("disposition"):
        issues.append(
            Issue(
                path="extension[eligibility-outcome]",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        )
    return issues

def invariant_eob_money(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """Per line: paid + patientShare should not exceed billed (fail-closed)."""
    if resource.get("resourceType") != "ExplanationOfBenefit":
        return []
    issues: list[Issue] = []
    for i, item in enumerate(resource.get("item") or []):
        if not isinstance(item, Mapping):
            continue

        def _m(suffix: str) -> float | None:
            for ext in item.get("extension") or []:
                if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith(suffix):
                    try:
                        return float(ext.get("valueString"))
                    except (TypeError, ValueError):
                        return None
            return None

        billed = _m("billed-aed")
        paid = _m("paid-aed")
        share = _m("patient-share-aed")
        if billed is None or paid is None or share is None:
            continue
        if paid + share > billed + 0.01:
            issues.append(
                Issue(
                    path=f"item[{i}].extension",
                    issue="paid_plus_share_gt_billed",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            )
    return issues


def invariant_payment_reconciliation_balance(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """Header paymentAmount must ≈ sum(detail.amount)."""
    if resource.get("resourceType") != "PaymentReconciliation":
        return []
    header = (resource.get("paymentAmount") or {}).get("value")
    try:
        header_f = float(header)
    except (TypeError, ValueError):
        return [
            Issue(
                path="paymentAmount",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    total = 0.0
    for i, d in enumerate(resource.get("detail") or []):
        if not isinstance(d, Mapping):
            continue
        try:
            total += float((d.get("amount") or {}).get("value"))
        except (TypeError, ValueError):
            return [
                Issue(
                    path=f"detail[{i}].amount",
                    issue="invalid",
                    code=CODE_DOMAIN_RULE,
                    http_status=422,
                )
            ]
    if abs(header_f - total) > 0.01:
        return [
            Issue(
                path="paymentAmount",
                issue="header_ne_sum_detail",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    return []


def invariant_provenance_decision_split(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    """WP-40: Provenance cannot claim model alone decided a clinical/financial outcome."""
    if resource.get("resourceType") != "Provenance":
        return []
    deciding = None
    for ext in resource.get("extension") or []:
        if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith(
            "deciding-agent"
        ):
            deciding = ext.get("valueString")
    rule_ids = ""
    for agent in resource.get("agent") or []:
        if not isinstance(agent, Mapping):
            continue
        for ext in agent.get("extension") or []:
            if isinstance(ext, Mapping) and str(ext.get("url", "")).endswith(
                "rule-ids"
            ):
                rule_ids = str(ext.get("valueString") or "")
    target_ref = ""
    for t in resource.get("target") or []:
        if isinstance(t, Mapping):
            target_ref = str(t.get("reference") or "")
            break
    target_type = target_ref.split("/")[0] if "/" in target_ref else ""
    decision_types = {
        "Claim",
        "ClaimResponse",
        "CoverageEligibilityResponse",
        "ExplanationOfBenefit",
        "PaymentReconciliation",
    }
    if target_type in decision_types and deciding == "model" and not rule_ids.strip():
        return [
            Issue(
                path="agent",
                issue="model_cannot_decide",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    if not deciding:
        return [
            Issue(
                path="extension[deciding-agent]",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    return []


def invariant_audit_event_entity(
    resource: Mapping[str, Any],
    _terms: TerminologyService | None = None,
) -> list[Issue]:
    if resource.get("resourceType") != "AuditEvent":
        return []
    if not (resource.get("entity") or []):
        return [
            Issue(
                path="entity",
                issue="required",
                code=CODE_DOMAIN_RULE,
                http_status=422,
            )
        ]
    return []


INVARIANTS: list[Invariant] = [
    invariant_emirates_id_format,
    invariant_terminology,
    invariant_one_principal_diagnosis,
    invariant_encounter_shape,
    invariant_encounter_one_principal,
    invariant_claim_amounts,
    invariant_claim_use,
    invariant_eligibility_response_shape,
    invariant_eob_money,
    invariant_payment_reconciliation_balance,
    invariant_provenance_decision_split,
    invariant_audit_event_entity,
]
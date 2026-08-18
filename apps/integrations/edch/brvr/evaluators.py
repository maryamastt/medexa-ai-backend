"""Load-bearing BRVR evaluators (WP-52). Each returns zero or more findings."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Callable

from apps.common.enums import ScrubSeverity
from apps.integrations.edch.brvr.catalog import PRIOR
from apps.integrations.edch.brvr.parsed import parse_ddmmyyyy
from apps.integrations.edch.xml.amount_rules import money
from apps.integrations.edch.xml.claim_submission_builder import MAX_CLAIM_SUBMISSION_BYTES

Evaluator = Callable[[dict, dict], list[dict[str, str]]]

_VALID_ACTIVITY_TYPES = frozenset({"3", "4", "5", "6", "8", "9"})
_PLACEHOLDER_CLINICIANS = frozenset({"", "n/a", "na", "unknown", "tbd", "none"})


def _finding(
    ecl_vr_id: str,
    message: str,
    *,
    object_: str,
    element: str,
    fix: str,
) -> dict[str, str]:
    return {
        "ecl_vr_id": ecl_vr_id,
        "object": object_,
        "element": element,
        "message": message,
        "required_fix": fix,
        "severity": ScrubSeverity.BLOCKER,
    }


def eval_003(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if parsed.get("payer_id"):
        return []
    return [
        _finding(
            "ECL-VR-003",
            "Claim.PayerID is missing.",
            object_="Claim",
            element="PayerID",
            fix="Set Claim.PayerID to the insurer license (INS/SP), not the TPA.",
        )
    ]


def eval_005(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    payer_id = parsed.get("payer_id") or ""
    tpa_codes = ctx.get("tpa_codes") or set()
    if payer_id and payer_id in tpa_codes:
        return [
            _finding(
                "ECL-VR-005",
                f"PayerID {payer_id!r} is a TPA code; PayerID must be INS/SP.",
                object_="Claim",
                element="PayerID",
                fix="Replace the TPA code in PayerID with the insurer PayerID.",
            )
        ]
    return []


def eval_014(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    gross, share, net = parsed.get("gross_dec"), parsed.get("patient_share_dec"), parsed.get("net_dec")
    if gross is None or share is None or net is None:
        return []
    if money(gross) < money(share) + money(net):
        return [
            _finding(
                "ECL-VR-014",
                "Claim.Gross must be >= PatientShare + Net.",
                object_="Claim",
                element="Gross",
                fix="Increase Gross or reduce PatientShare/Net so Gross >= PatientShare + Net.",
            )
        ]
    return []


def eval_016(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    nets: list[Decimal] = []
    for act in parsed.get("activities") or []:
        raw = act.get("net")
        if raw in (None, ""):
            return [
                _finding(
                    "ECL-VR-016",
                    "Activity.Net is missing; cannot verify Claim.Net = sum(Activity.Net).",
                    object_="Claim",
                    element="Net",
                    fix="Set Claim.Net to the sum of all Activity.Net values.",
                )
            ]
        nets.append(money(raw))
    claim_net = parsed.get("net_dec")
    if claim_net is None:
        return [
            _finding(
                "ECL-VR-016",
                "Claim.Net is missing.",
                object_="Claim",
                element="Net",
                fix="Set Claim.Net to the sum of all Activity.Net values.",
            )
        ]
    if money(claim_net) != money(sum(nets, Decimal("0.00"))):
        return [
            _finding(
                "ECL-VR-016",
                "Claim.Net must equal the sum of Activity.Net.",
                object_="Claim",
                element="Net",
                fix="Set Claim.Net to the sum of all Activity.Net values.",
            )
        ]
    return []


def eval_017(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    principals = [
        d
        for d in parsed.get("diagnoses") or []
        if str(d.get("type") or "").lower() == "principal"
    ]
    if len(principals) == 1:
        return []
    return [
        _finding(
            "ECL-VR-017",
            f"Exactly one Principal diagnosis is required (found {len(principals)}).",
            object_="Diagnosis",
            element="Type",
            fix="Mark exactly one diagnosis as Principal; remaining as Secondary.",
        )
    ]


def eval_018(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    flag = (parsed.get("disposition_flag") or "").upper()
    if flag in {"TEST", "PRODUCTION"}:
        return []
    return [
        _finding(
            "ECL-VR-018",
            "Header.DispositionFlag must be TEST or PRODUCTION.",
            object_="Header",
            element="DispositionFlag",
            fix="Set DispositionFlag to TEST (non-prod) or PRODUCTION (live).",
        )
    ]


def eval_039(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    today: date = ctx.get("today")
    parsed_date = parse_ddmmyyyy(parsed.get("transaction_date"))
    if parsed_date == today:
        return []
    return [
        _finding(
            "ECL-VR-039",
            "Header.TransactionDate must equal the current date.",
            object_="Header",
            element="TransactionDate",
            fix="Set Header.TransactionDate to today's date (DD/MM/YYYY).",
        )
    ]


def eval_040(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    if not parsed.get("activities"):
        findings.append(
            _finding(
                "ECL-VR-040",
                "At least one Activity is required.",
                object_="Activity",
                element="Type",
                fix="Add at least one Activity with a valid Type.",
            )
        )
        return findings
    for act in parsed["activities"]:
        if act.get("type") not in _VALID_ACTIVITY_TYPES:
            findings.append(
                _finding(
                    "ECL-VR-040",
                    f"Activity.Type {act.get('type')!r} is not a valid activity type.",
                    object_="Activity",
                    element="Type",
                    fix="Use a valid Activity.Type (e.g. 3 procedure, 8 consultation).",
                )
            )
    return findings


def eval_042(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        code = (act.get("code") or "").strip()
        if not code:
            findings.append(
                _finding(
                    "ECL-VR-042",
                    "Activity.Code is required.",
                    object_="Activity",
                    element="Code",
                    fix="Set Activity.Code (consultation code 9, or the CPT/DHA service code).",
                )
            )
        elif act.get("type") == "8" and code != "9":
            findings.append(
                _finding(
                    "ECL-VR-042",
                    "Consultation Activity.Type 8 must use Code 9.",
                    object_="Activity",
                    element="Code",
                    fix="Set Activity.Code to 9 for consultation type 8.",
                )
            )
    return findings


def eval_043(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        if not (act.get("clinician") or "").strip():
            findings.append(
                _finding(
                    "ECL-VR-043",
                    "Activity.Clinician is required.",
                    object_="Activity",
                    element="Clinician",
                    fix="Populate Activity.Clinician with the clinician license id.",
                )
            )
    return findings


def eval_044(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        clinician = (act.get("clinician") or "").strip().lower()
        if clinician in _PLACEHOLDER_CLINICIANS:
            findings.append(
                _finding(
                    "ECL-VR-044",
                    "Activity.Clinician must be a licensed practitioner id, not a placeholder.",
                    object_="Activity",
                    element="Clinician",
                    fix="Use a licensed clinician id; blank or placeholder values are not allowed.",
                )
            )
    return findings


def eval_052(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if parsed.get("sender_id"):
        return []
    return [
        _finding(
            "ECL-VR-052",
            "Header.SenderID is required (facility license).",
            object_="Header",
            element="SenderID",
            fix="Set Header.SenderID to the facility DHA license.",
        )
    ]


def eval_061(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        clinician = (act.get("clinician") or "").lower()
        if "pharm" in clinician:
            findings.append(
                _finding(
                    "ECL-VR-061",
                    "Activity.Clinician must not be a pharmacist for this activity.",
                    object_="Activity",
                    element="Clinician",
                    fix="Assign a non-pharmacist licensed clinician to the activity.",
                )
            )
    return findings


def eval_071(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    txn = parse_ddmmyyyy(parsed.get("transaction_date"))
    start = parse_ddmmyyyy(parsed.get("encounter_start"))
    if txn and start and start > txn:
        return [
            _finding(
                "ECL-VR-071",
                "Encounter.Start must not be after TransactionDate.",
                object_="Encounter",
                element="Start",
                fix="Correct Encounter.Start so it is on or before TransactionDate.",
            )
        ]
    return []


def eval_072(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    txn = parse_ddmmyyyy(parsed.get("transaction_date"))
    findings = []
    for act in parsed.get("activities") or []:
        start = parse_ddmmyyyy(act.get("start"))
        if txn and start and start > txn:
            findings.append(
                _finding(
                    "ECL-VR-072",
                    "Activity.Start must not be after TransactionDate.",
                    object_="Activity",
                    element="Start",
                    fix="Correct Activity.Start so it is on or before TransactionDate.",
                )
            )
    return findings


def eval_073(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    start = parse_ddmmyyyy(parsed.get("encounter_start"))
    end = parse_ddmmyyyy(parsed.get("encounter_end"))
    if start and end and start > end:
        return [
            _finding(
                "ECL-VR-073",
                "Encounter.Start must not be after Encounter.End.",
                object_="Encounter",
                element="Start",
                fix="Correct Encounter start/end so the window is valid.",
            )
        ]
    return []


def eval_074(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    enc = parse_ddmmyyyy(parsed.get("encounter_start"))
    findings = []
    for act in parsed.get("activities") or []:
        start = parse_ddmmyyyy(act.get("start"))
        if enc and start and start < enc:
            findings.append(
                _finding(
                    "ECL-VR-074",
                    "Activity.Start must fall on or after Encounter.Start.",
                    object_="Activity",
                    element="Start",
                    fix="Set Activity.Start on or after Encounter.Start.",
                )
            )
    return findings


def eval_094(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    # Same invariant as 017; keep a distinct id for the register.
    dup = eval_017(parsed, ctx)
    for item in dup:
        item["ecl_vr_id"] = "ECL-VR-094"
        item["required_fix"] = "Keep exactly one Principal diagnosis."
    return dup


def eval_095(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if parsed.get("receiver_id"):
        return []
    return [
        _finding(
            "ECL-VR-095",
            "Header.ReceiverID is required.",
            object_="Header",
            element="ReceiverID",
            fix="Set ReceiverID to the TPA code, or to PayerID when billed direct.",
        )
    ]


def eval_096(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    raw: bytes = parsed.get("xml_bytes") or b""
    if raw.count(b"<?xml") > 1:
        return [
            _finding(
                "ECL-VR-096",
                "The file must contain exactly one XML document.",
                object_="File",
                element="XML",
                fix="Submit a single Claim.Submission XML document.",
            )
        ]
    return []


def eval_098(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    raw: bytes = parsed.get("xml_bytes") or b""
    if len(raw) > MAX_CLAIM_SUBMISSION_BYTES:
        return [
            _finding(
                "ECL-VR-098",
                "The submission file exceeds the 6MB limit.",
                object_="File",
                element="Size",
                fix="Reduce attachments/payload so the file is <= 6MB.",
            )
        ]
    return []


def eval_155(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    hits = eval_005(parsed, ctx)
    if not hits:
        return []
    return [
        _finding(
            "ECL-VR-155",
            hits[0]["message"],
            object_="Claim",
            element="PayerID",
            fix="Move the TPA code to ReceiverID and keep insurer PayerID.",
        )
    ]


def _two_decimals(raw: str | None) -> bool:
    if raw is None or "." not in raw:
        return False
    return len(raw.split(".", 1)[1]) == 2


def eval_171(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if _two_decimals(parsed.get("gross")):
        return []
    return [
        _finding(
            "ECL-VR-171",
            "Claim.Gross must have two decimal places.",
            object_="Claim",
            element="Gross",
            fix="Format Gross with two decimal places.",
        )
    ]


def eval_172(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if _two_decimals(parsed.get("patient_share")):
        return []
    return [
        _finding(
            "ECL-VR-172",
            "Claim.PatientShare must have two decimal places.",
            object_="Claim",
            element="PatientShare",
            fix="Format PatientShare with two decimal places.",
        )
    ]


def eval_173(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if _two_decimals(parsed.get("net")):
        return []
    return [
        _finding(
            "ECL-VR-173",
            "Claim.Net must have two decimal places.",
            object_="Claim",
            element="Net",
            fix="Format Net with two decimal places.",
        )
    ]


def eval_174(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        if not _two_decimals(act.get("net")):
            findings.append(
                _finding(
                    "ECL-VR-174",
                    "Activity.Net must have two decimal places.",
                    object_="Activity",
                    element="Net",
                    fix="Format each Activity.Net with two decimal places.",
                )
            )
    return findings


def eval_192(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if parsed.get("encounter_type") != "3":
        return []
    has_drg = False
    for act in parsed.get("activities") or []:
        for obs in act.get("observations") or []:
            code = (obs.get("code") or "").upper()
            if "DRG" in code or code.startswith("IR-DRG"):
                has_drg = True
    if has_drg:
        return []
    return [
        _finding(
            "ECL-VR-192",
            "Inpatient encounters require a DRG (IR-DRG).",
            object_="Encounter",
            element="DRG",
            fix="Add the IR-DRG on the inpatient encounter before submission.",
        )
    ]


def eval_001(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    findings = []
    for act in parsed.get("activities") or []:
        for obs in act.get("observations") or []:
            if (obs.get("type") or "").lower() != "file":
                continue
            value = (obs.get("value") or obs.get("code") or "").lower()
            if value and not value.endswith(".pdf"):
                findings.append(
                    _finding(
                        "ECL-VR-001",
                        "Attachments must be PDF.",
                        object_="Attachment",
                        element="File",
                        fix="Convert the attachment to PDF before submission.",
                    )
                )
    return findings


def eval_187(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if ctx.get("transaction_type") != PRIOR:
        return []
    if parsed.get("has_encounter"):
        return []
    return [
        _finding(
            "ECL-VR-187",
            "Prior.Request Authorization must have exactly one Encounter.",
            object_="Authorization",
            element="Encounter",
            fix="Include one Encounter under Authorization.",
        )
    ]


def eval_189(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    if ctx.get("transaction_type") != PRIOR:
        return []
    if parsed.get("activities"):
        return []
    return [
        _finding(
            "ECL-VR-189",
            "Prior.Request must have at least one Activity.",
            object_="Authorization",
            element="Activity",
            fix="Add at least one Activity to the Prior.Request.",
        )
    ]


def eval_188(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    hits = eval_017(parsed, ctx)
    remapped = []
    for hit in hits:
        remapped.append(
            _finding(
                "ECL-VR-188",
                hit["message"],
                object_="Authorization",
                element="Diagnosis",
                fix="Add diagnoses and mark exactly one as Principal.",
            )
        )
    return remapped


def eval_190(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    hits = eval_043(parsed, ctx)
    return [
        _finding(
            "ECL-VR-190",
            hit["message"],
            object_="Activity",
            element="Clinician",
            fix="Populate Activity.Clinician on the prior-authorization request.",
        )
        for hit in hits
    ]


def eval_191(parsed: dict, ctx: dict) -> list[dict[str, str]]:
    hits = eval_044(parsed, ctx)
    return [
        _finding(
            "ECL-VR-191",
            hit["message"],
            object_="Activity",
            element="Clinician",
            fix="Use a licensed clinician id on the prior-authorization request.",
        )
        for hit in hits
    ]


EVALUATORS: dict[str, Evaluator] = {
    "ECL-VR-001": eval_001,
    "ECL-VR-003": eval_003,
    "ECL-VR-005": eval_005,
    "ECL-VR-014": eval_014,
    "ECL-VR-016": eval_016,
    "ECL-VR-017": eval_017,
    "ECL-VR-018": eval_018,
    "ECL-VR-039": eval_039,
    "ECL-VR-040": eval_040,
    "ECL-VR-042": eval_042,
    "ECL-VR-043": eval_043,
    "ECL-VR-044": eval_044,
    "ECL-VR-052": eval_052,
    "ECL-VR-056": eval_052,  # same presence check until allowed-license registry exists
    "ECL-VR-061": eval_061,
    "ECL-VR-071": eval_071,
    "ECL-VR-072": eval_072,
    "ECL-VR-073": eval_073,
    "ECL-VR-074": eval_074,
    "ECL-VR-094": eval_094,
    "ECL-VR-095": eval_095,
    "ECL-VR-096": eval_096,
    "ECL-VR-098": eval_098,
    "ECL-VR-155": eval_155,
    "ECL-VR-171": eval_171,
    "ECL-VR-172": eval_172,
    "ECL-VR-173": eval_173,
    "ECL-VR-174": eval_174,
    "ECL-VR-187": eval_187,
    "ECL-VR-188": eval_188,
    "ECL-VR-189": eval_189,
    "ECL-VR-190": eval_190,
    "ECL-VR-191": eval_191,
    "ECL-VR-192": eval_192,
}

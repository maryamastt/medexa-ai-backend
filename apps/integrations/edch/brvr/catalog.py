"""
Load-bearing eClaimLink BRVR rows (release 18 Apr 2022) used until the
verbatim full register (ECL-VR-001..194) is imported.

SOW WP-52: DHA base is immutable (`local=False`). Medexa overlays use
`local=True` and must never overwrite a DHA row.
"""

from __future__ import annotations

from typing import Any

REGISTER_VERSION = "2022-04-18"
REGISTER_RELEASED_ON = "2022-04-18"

CLAIM = "Claim.Submission"
PRIOR = "Prior.Request"
RA = "Remittance.Advice"
PERSON = "Person.Register"

_ALL_OUTBOUND = [CLAIM, PRIOR]


def _rule(
    ecl_vr_id: str,
    object_: str,
    element: str,
    rule: str,
    transactions: list[str],
    *,
    fix: str,
    local: bool = False,
) -> dict[str, Any]:
    return {
        "ecl_vr_id": ecl_vr_id,
        "object": object_,
        "element": element,
        "rule": rule,
        "transactions": transactions,
        "fix": fix,
        "local": local,
    }


LOAD_BEARING_RULES: list[dict[str, Any]] = [
    _rule(
        "ECL-VR-001",
        "Attachment",
        "File",
        "Attachments, where present, must be PDF.",
        _ALL_OUTBOUND,
        fix="Convert the attachment to PDF before submission.",
    ),
    _rule(
        "ECL-VR-003",
        "Claim",
        "PayerID",
        "PayerID must be present.",
        [CLAIM, PRIOR],
        fix="Set Claim.PayerID to the insurer license (INS/SP), not the TPA.",
    ),
    _rule(
        "ECL-VR-005",
        "Claim",
        "PayerID",
        "PayerID must be a valid insurer (INS/SP), not a TPA.",
        [CLAIM, PRIOR],
        fix="Replace the TPA code in PayerID with the insurer PayerID.",
    ),
    _rule(
        "ECL-VR-014",
        "Claim",
        "Gross",
        "Gross must be greater than or equal to PatientShare + Net.",
        [CLAIM],
        fix="Increase Gross or reduce PatientShare/Net so Gross >= PatientShare + Net.",
    ),
    _rule(
        "ECL-VR-016",
        "Claim",
        "Net",
        "Net must equal the sum of Activity.Net.",
        [CLAIM],
        fix="Set Claim.Net to the sum of all Activity.Net values.",
    ),
    _rule(
        "ECL-VR-017",
        "Diagnosis",
        "Type",
        "The claim must contain exactly one Principal diagnosis.",
        [CLAIM, PRIOR],
        fix="Mark exactly one diagnosis as Principal; remaining as Secondary.",
    ),
    _rule(
        "ECL-VR-018",
        "Header",
        "DispositionFlag",
        "DispositionFlag must be TEST or PRODUCTION.",
        [CLAIM, PRIOR, RA, PERSON],
        fix="Set DispositionFlag to TEST (non-prod) or PRODUCTION (live).",
    ),
    _rule(
        "ECL-VR-039",
        "Header",
        "TransactionDate",
        "TransactionDate must equal the current date.",
        [CLAIM, PRIOR],
        fix="Set Header.TransactionDate to today's date (DD/MM/YYYY).",
    ),
    _rule(
        "ECL-VR-040",
        "Activity",
        "Type",
        "Each activity must have a valid type.",
        [CLAIM, PRIOR],
        fix="Use a valid Activity.Type (e.g. 3 procedure, 8 consultation).",
    ),
    _rule(
        "ECL-VR-042",
        "Activity",
        "Code",
        "Each activity must have a valid code for its type.",
        [CLAIM, PRIOR],
        fix="Set Activity.Code (consultation code 9, or the CPT/DHA service code).",
    ),
    _rule(
        "ECL-VR-043",
        "Activity",
        "Clinician",
        "Ordering/rendering clinician must be present.",
        [CLAIM, PRIOR],
        fix="Populate Activity.Clinician with the clinician license id.",
    ),
    _rule(
        "ECL-VR-044",
        "Activity",
        "Clinician",
        "Clinician must be a licensed practitioner.",
        [CLAIM, PRIOR],
        fix="Use a licensed clinician id; blank or placeholder values are not allowed.",
    ),
    _rule(
        "ECL-VR-052",
        "Header",
        "SenderID",
        "SenderID must be present (facility eClaimLink license).",
        [CLAIM, PRIOR],
        fix="Set Header.SenderID to the facility DHA license.",
    ),
    _rule(
        "ECL-VR-056",
        "Header",
        "SenderID",
        "SenderID must be on the eClaimLink allowed-license list.",
        [CLAIM, PRIOR],
        fix="Provision the facility license on the tenant before dispatch.",
    ),
    _rule(
        "ECL-VR-061",
        "Activity",
        "Clinician",
        "Clinician must not be a pharmacist for this activity type.",
        [CLAIM, PRIOR],
        fix="Assign a non-pharmacist licensed clinician to the activity.",
    ),
    _rule(
        "ECL-VR-071",
        "Encounter",
        "Start",
        "Encounter.Start must not be after TransactionDate.",
        [CLAIM, PRIOR],
        fix="Correct Encounter.Start so it is on or before TransactionDate.",
    ),
    _rule(
        "ECL-VR-072",
        "Activity",
        "Start",
        "Activity.Start must not be after TransactionDate.",
        [CLAIM, PRIOR],
        fix="Correct Activity.Start so it is on or before TransactionDate.",
    ),
    _rule(
        "ECL-VR-073",
        "Encounter",
        "Start",
        "Encounter.Start must not be after Encounter.End when End is present.",
        [CLAIM, PRIOR],
        fix="Correct Encounter start/end so the window is valid.",
    ),
    _rule(
        "ECL-VR-074",
        "Activity",
        "Start",
        "Activity.Start must fall on or after Encounter.Start.",
        [CLAIM, PRIOR],
        fix="Set Activity.Start on or after Encounter.Start.",
    ),
    _rule(
        "ECL-VR-094",
        "Diagnosis",
        "Type",
        "Principal diagnosis count must equal 1.",
        [CLAIM, PRIOR],
        fix="Keep exactly one Principal diagnosis.",
    ),
    _rule(
        "ECL-VR-095",
        "Header",
        "ReceiverID",
        "ReceiverID must be present; when a TPA is used it is the receiver.",
        [CLAIM, PRIOR],
        fix="Set ReceiverID to the TPA code, or to PayerID when billed direct.",
    ),
    _rule(
        "ECL-VR-096",
        "File",
        "XML",
        "The submission file must contain exactly one XML document.",
        [CLAIM, PRIOR, RA, PERSON],
        fix="Submit a single Claim.Submission XML document.",
    ),
    _rule(
        "ECL-VR-098",
        "File",
        "Size",
        "The submission file must not exceed 6MB.",
        [CLAIM, PRIOR, RA, PERSON],
        fix="Reduce attachments/payload so the file is <= 6MB.",
    ),
    _rule(
        "ECL-VR-155",
        "Claim",
        "PayerID",
        "PayerID is the insurer; TPA is ReceiverID, never PayerID.",
        [CLAIM, PRIOR],
        fix="Move the TPA code to ReceiverID and keep insurer PayerID.",
    ),
    _rule(
        "ECL-VR-171",
        "Claim",
        "Gross",
        "Gross must have two decimal places.",
        [CLAIM],
        fix="Format Gross with two decimal places.",
    ),
    _rule(
        "ECL-VR-172",
        "Claim",
        "PatientShare",
        "PatientShare must have two decimal places.",
        [CLAIM],
        fix="Format PatientShare with two decimal places.",
    ),
    _rule(
        "ECL-VR-173",
        "Claim",
        "Net",
        "Net must have two decimal places.",
        [CLAIM],
        fix="Format Net with two decimal places.",
    ),
    _rule(
        "ECL-VR-174",
        "Activity",
        "Net",
        "Activity.Net must have two decimal places.",
        [CLAIM],
        fix="Format each Activity.Net with two decimal places.",
    ),
    _rule(
        "ECL-VR-187",
        "Authorization",
        "Encounter",
        "Prior.Request Authorization must have exactly one Encounter.",
        [PRIOR],
        fix="Include one Encounter under Authorization.",
    ),
    _rule(
        "ECL-VR-188",
        "Authorization",
        "Diagnosis",
        "Prior.Request must have at least one diagnosis with Principal count = 1.",
        [PRIOR],
        fix="Add diagnoses and mark exactly one as Principal.",
    ),
    _rule(
        "ECL-VR-189",
        "Authorization",
        "Activity",
        "Prior.Request must have at least one Activity.",
        [PRIOR],
        fix="Add at least one Activity to the Prior.Request.",
    ),
    _rule(
        "ECL-VR-190",
        "Activity",
        "Clinician",
        "Ordering clinician must be present on Prior.Request.",
        [PRIOR],
        fix="Populate Activity.Clinician on the prior-authorization request.",
    ),
    _rule(
        "ECL-VR-191",
        "Activity",
        "Clinician",
        "Ordering clinician must be licensed on Prior.Request.",
        [PRIOR],
        fix="Use a licensed clinician id on the prior-authorization request.",
    ),
    _rule(
        "ECL-VR-192",
        "Encounter",
        "DRG",
        "Inpatient encounters require a DRG.",
        [CLAIM],
        fix="Add the IR-DRG on the inpatient encounter before submission.",
    ),
]

"""
Claim.Submission XML projection (WP-45).

Produces the eClaimLink Claim.Submission shape (Header → Claim → Encounter,
Diagnosis[], Activity[] + Observations) with
``xsi:noNamespaceSchemaLocation="ClaimSubmission.xsd"``.

Signing (WP-50) and SOAP upload (WP-49) are out of scope. Full BRVR register
is WP-52; this builder enforces the load-bearing structural/arithmetic edits
named in SOW WP-45.
"""

from __future__ import annotations

from pathlib import Path
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from xml.etree import ElementTree as ET

from django.utils import timezone

from apps.common.enums import DiagnosisType, EncounterType
from apps.integrations.edch.exceptions import EdchClaimSubmissionError
from apps.integrations.edch.xml.amount_rules import format_money, money, validate_claim_amounts

XSI = "http://www.w3.org/2001/XMLSchema-instance"
CLAIM_SUBMISSION_XSD = "ClaimSubmission.xsd"
CLAIM_SUBMISSION_XSD_PATH = (
    Path(__file__).resolve().parent.parent / "xsd" / "ClaimSubmission.xsd"
)
MAX_CLAIM_SUBMISSION_BYTES = 6 * 1024 * 1024  # ECL-VR-096 / ECL-VR-098
_CONSULT_CPT = re.compile(r"^992[014]\d{2}$")

_ENCOUNTER_TYPE_MAP = {
    EncounterType.OUTPATIENT: "1",
    EncounterType.EMERGENCY: "2",
    EncounterType.INPATIENT: "3",
    EncounterType.DAY_CASE: "4",
}


@dataclass(frozen=True, slots=True)
class ClaimSubmissionXml:
    xml_bytes: bytes
    sender_id: str
    receiver_id: str
    payer_id: str
    claim_id: str
    disposition_flag: str
    record_count: int
    principal_count: int
    activity_count: int

    def __repr__(self) -> str:
        return (
            f"ClaimSubmissionXml(claim_id={self.claim_id!r}, "
            f"sender_id={self.sender_id!r}, receiver_id={self.receiver_id!r}, "
            f"payer_id={self.payer_id!r}, disposition_flag={self.disposition_flag!r}, "
            f"bytes={len(self.xml_bytes)}, activities={self.activity_count})"
        )


def eclaim_date(value: date | datetime | None, *, field: str) -> str:
    """DHA eClaimLink header/encounter dates are DD/MM/YYYY (ECL-VR-039)."""
    if value is None:
        raise EdchClaimSubmissionError(
            f"{field} is required on Claim.Submission.",
            ecl_vr_id="ECL-VR-039",
        )
    if isinstance(value, datetime):
        value = timezone.localtime(value).date() if timezone.is_aware(value) else value.date()
    return value.strftime("%d/%m/%Y")


def activity_type_and_code(cpt: str) -> tuple[str, str]:
    """
    Consultation → Type 8 / Code 9; procedure → Type 3 / CPT (SOW WP-45).
    """
    code = (cpt or "").strip()
    if not code:
        raise EdchClaimSubmissionError(
            "Activity.Code is required (ECL-VR-040/042).",
            ecl_vr_id="ECL-VR-042",
        )
    if code == "9" or _CONSULT_CPT.match(code):
        return "8", "9"
    return "3", code


def _text(parent: ET.Element, tag: str, value: str | int | Decimal) -> ET.Element:
    child = ET.SubElement(parent, tag)
    child.text = str(value)
    return child


def build_claim_submission_xml(
    *,
    sender_id: str,
    receiver_id: str,
    payer_id: str,
    provider_id: str,
    claim_id: str,
    member_id: str,
    emirates_id: str,
    disposition_flag: str,
    transaction_date: date,
    encounter_type: str,
    encounter_start: datetime | date,
    encounter_end: datetime | date | None,
    facility_id: str,
    diagnoses: list[dict],
    activities: list[dict],
    gross: Decimal,
    patient_share: Decimal,
    net: Decimal | None = None,
) -> ClaimSubmissionXml:
    """
    Render one Claim.Submission XML document.

    ``diagnoses`` items: ``{type, code}``
    ``activities`` items: ``{id, start, code, quantity, net, clinician, observations?}``
    ``observations`` items: ``{type, code, value, value_type}``
    """
    sender_id = (sender_id or "").strip()
    receiver_id = (receiver_id or "").strip()
    payer_id = (payer_id or "").strip()
    provider_id = (provider_id or sender_id).strip()
    claim_id = (claim_id or "").strip()
    member_id = (member_id or "").strip()
    emirates_id = (emirates_id or "").strip()
    disposition_flag = (disposition_flag or "").strip().upper()

    if not sender_id:
        raise EdchClaimSubmissionError(
            "Header.SenderID is required (facility license; ECL-VR-052/056).",
            ecl_vr_id="ECL-VR-052",
        )
    if not receiver_id:
        raise EdchClaimSubmissionError(
            "Header.ReceiverID is required (ECL-VR-095/155).",
            ecl_vr_id="ECL-VR-095",
        )
    if not payer_id:
        raise EdchClaimSubmissionError(
            "Claim.PayerID is required and must be a valid INS/SP, not TPA "
            "(ECL-VR-003/005/155).",
            ecl_vr_id="ECL-VR-003",
        )
    if not claim_id:
        raise EdchClaimSubmissionError("Claim.ID is required.")
    if not member_id:
        raise EdchClaimSubmissionError("Claim.MemberID is required.")
    if not emirates_id:
        raise EdchClaimSubmissionError("Claim.EmiratesIDNumber is required.")
    if disposition_flag not in {"TEST", "PRODUCTION"}:
        raise EdchClaimSubmissionError(
            "Header.DispositionFlag must be TEST or PRODUCTION (ECL-VR-018).",
            ecl_vr_id="ECL-VR-018",
        )

    if not activities:
        raise EdchClaimSubmissionError(
            "Claim.Submission requires at least one Activity (ECL-VR-040).",
            ecl_vr_id="ECL-VR-040",
        )

    principal = [
        d for d in diagnoses if str(d.get("type") or "").lower() == "principal"
    ]
    if len(principal) != 1:
        raise EdchClaimSubmissionError(
            "Claim.Submission must have exactly one Principal diagnosis "
            f"(got {len(principal)}) (ECL-VR-017/094).",
            ecl_vr_id="ECL-VR-017",
        )
    if not diagnoses:
        raise EdchClaimSubmissionError(
            "Claim.Submission requires at least one Diagnosis (ECL-VR-017).",
            ecl_vr_id="ECL-VR-017",
        )

    activity_nets = [money(a["net"]) for a in activities]
    claim_net = money(net) if net is not None else money(sum(activity_nets, Decimal("0.00")))
    validate_claim_amounts(
        gross=money(gross),
        patient_share=money(patient_share),
        net=claim_net,
        activity_nets=activity_nets,
    )

    enc_type = _ENCOUNTER_TYPE_MAP.get(encounter_type, encounter_type)
    if enc_type not in {"1", "2", "3", "4"}:
        enc_type = "1"

    ET.register_namespace("xsi", XSI)
    root = ET.Element("Claim.Submission")
    root.set(f"{{{XSI}}}noNamespaceSchemaLocation", CLAIM_SUBMISSION_XSD)

    header = ET.SubElement(root, "Header")
    _text(header, "SenderID", sender_id)
    _text(header, "ReceiverID", receiver_id)
    _text(header, "TransactionDate", eclaim_date(transaction_date, field="TransactionDate"))
    _text(header, "RecordCount", "1")
    _text(header, "DispositionFlag", disposition_flag)

    claim_el = ET.SubElement(root, "Claim")
    _text(claim_el, "ID", claim_id)
    _text(claim_el, "MemberID", member_id)
    _text(claim_el, "PayerID", payer_id)
    _text(claim_el, "ProviderID", provider_id)
    _text(claim_el, "EmiratesIDNumber", emirates_id)
    _text(claim_el, "Gross", format_money(gross))
    _text(claim_el, "PatientShare", format_money(patient_share))
    _text(claim_el, "Net", format_money(claim_net))

    encounter_el = ET.SubElement(claim_el, "Encounter")
    _text(encounter_el, "FacilityID", (facility_id or sender_id).strip())
    _text(encounter_el, "Type", enc_type)
    _text(encounter_el, "Start", eclaim_date(encounter_start, field="Encounter.Start"))
    if encounter_end is not None:
        _text(encounter_el, "End", eclaim_date(encounter_end, field="Encounter.End"))

    for diagnosis in diagnoses:
        diag_el = ET.SubElement(claim_el, "Diagnosis")
        dtype = str(diagnosis.get("type") or "")
        if dtype == DiagnosisType.PRINCIPAL or dtype.lower() == "principal":
            dtype = "Principal"
        else:
            dtype = "Secondary"
        _text(diag_el, "Type", dtype)
        _text(diag_el, "Code", str(diagnosis.get("code") or "").strip())

    for activity in activities:
        act_el = ET.SubElement(claim_el, "Activity")
        _text(act_el, "ID", str(activity.get("id") or "").strip())
        _text(act_el, "Start", eclaim_date(activity.get("start") or encounter_start, field="Activity.Start"))
        a_type, a_code = activity_type_and_code(str(activity.get("code") or ""))
        _text(act_el, "Type", a_type)
        _text(act_el, "Code", a_code)
        qty = money(activity.get("quantity") or 1)
        _text(act_el, "Quantity", format_money(qty))
        _text(act_el, "Net", format_money(activity["net"]))
        clinician = str(activity.get("clinician") or "").strip()
        if not clinician:
            raise EdchClaimSubmissionError(
                "Activity.Clinician is required (ECL-VR-043/044/061).",
                ecl_vr_id="ECL-VR-043",
            )
        _text(act_el, "Clinician", clinician)
        for obs in activity.get("observations") or []:
            obs_el = ET.SubElement(act_el, "Observation")
            _text(obs_el, "Type", str(obs.get("type") or "Text"))
            _text(obs_el, "Code", str(obs.get("code") or ""))
            _text(obs_el, "Value", str(obs.get("value") or ""))
            _text(obs_el, "ValueType", str(obs.get("value_type") or "String"))

    xml_bytes = _serialize_single_xml(root)
    if len(xml_bytes) > MAX_CLAIM_SUBMISSION_BYTES:
        raise EdchClaimSubmissionError(
            "Claim.Submission XML exceeds the 6MB limit (ECL-VR-096/098).",
            ecl_vr_id="ECL-VR-096",
        )

    return ClaimSubmissionXml(
        xml_bytes=xml_bytes,
        sender_id=sender_id,
        receiver_id=receiver_id,
        payer_id=payer_id,
        claim_id=claim_id,
        disposition_flag=disposition_flag,
        record_count=1,
        principal_count=len(principal),
        activity_count=len(activities),
    )


def _serialize_single_xml(root: ET.Element) -> bytes:
    """Exactly one XML document (ECL-VR-096/098) with XML declaration."""
    ET.indent(root, space="  ")
    body = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    # Guard against accidental concatenation of a second document.
    if body.count(b"<?xml") != 1:
        raise EdchClaimSubmissionError(
            "Claim.Submission file must contain exactly one XML document "
            "(ECL-VR-096/098).",
            ecl_vr_id="ECL-VR-096",
        )
    return body


def assert_claim_submission_xsd(xml_bytes: bytes) -> None:
    """Confirm the payload declares ClaimSubmission.xsd and the schema file exists."""
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise EdchClaimSubmissionError(
            "Claim.Submission XML is not well-formed.",
            ecl_vr_id="ECL-VR-096",
        ) from exc
    if root.tag != "Claim.Submission":
        raise EdchClaimSubmissionError(
            f"Expected Claim.Submission root, got {root.tag!r}.",
            ecl_vr_id="ECL-VR-096",
        )
    loc = root.get(f"{{{XSI}}}noNamespaceSchemaLocation") or ""
    if loc != CLAIM_SUBMISSION_XSD:
        raise EdchClaimSubmissionError(
            "Claim.Submission must declare ClaimSubmission.xsd "
            "(xsi:noNamespaceSchemaLocation).",
            ecl_vr_id="ECL-VR-096",
        )
    if not CLAIM_SUBMISSION_XSD_PATH.is_file():
        raise EdchClaimSubmissionError(
            "ClaimSubmission.xsd is missing from the adapter XSD directory.",
            ecl_vr_id="ECL-VR-096",
        )

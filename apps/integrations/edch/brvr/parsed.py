"""Parse Claim.Submission XML into a dict for BRVR evaluators (WP-52)."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET

from apps.integrations.edch.exceptions import EdchClaimSubmissionError


def parse_ddmmyyyy(raw: str | None) -> date | None:
    text = (raw or "").strip()
    if not text:
        return None
    try:
        return datetime.strptime(text, "%d/%m/%Y").date()
    except ValueError:
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            return None


def _dec(raw: str | None) -> Decimal | None:
    if raw is None or str(raw).strip() == "":
        return None
    try:
        return Decimal(str(raw).strip())
    except InvalidOperation:
        return None


def _text(el: ET.Element | None, tag: str) -> str:
    if el is None:
        return ""
    child = el.find(tag)
    return (child.text or "").strip() if child is not None else ""


def parse_claim_submission_xml(xml_bytes: bytes) -> dict:
    if not xml_bytes:
        raise EdchClaimSubmissionError("Empty Claim.Submission XML.", ecl_vr_id="ECL-VR-096")
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise EdchClaimSubmissionError(
            "Claim.Submission XML is not well-formed.",
            ecl_vr_id="ECL-VR-096",
        ) from exc

    header = root.find("Header")
    body = root.find("Claim")
    if body is None:
        body = root.find("Authorization")
    encounter = body.find("Encounter") if body is not None else None

    diagnoses = []
    activities = []
    if body is not None:
        for diag in body.findall("Diagnosis"):
            diagnoses.append(
                {"type": _text(diag, "Type"), "code": _text(diag, "Code")}
            )
        for act in body.findall("Activity"):
            observations = [
                {
                    "type": _text(obs, "Type"),
                    "code": _text(obs, "Code"),
                    "value": _text(obs, "Value"),
                    "value_type": _text(obs, "ValueType"),
                }
                for obs in act.findall("Observation")
            ]
            activities.append(
                {
                    "id": _text(act, "ID"),
                    "start": _text(act, "Start"),
                    "type": _text(act, "Type"),
                    "code": _text(act, "Code"),
                    "quantity": _text(act, "Quantity"),
                    "net": _text(act, "Net"),
                    "clinician": _text(act, "Clinician"),
                    "observations": observations,
                }
            )

    return {
        "root_tag": root.tag,
        "xml_bytes": xml_bytes,
        "xml_declaration_count": xml_bytes.count(b"<?xml"),
        "sender_id": _text(header, "SenderID"),
        "receiver_id": _text(header, "ReceiverID"),
        "transaction_date": _text(header, "TransactionDate"),
        "record_count": _text(header, "RecordCount"),
        "disposition_flag": _text(header, "DispositionFlag"),
        "claim_id": _text(body, "ID"),
        "member_id": _text(body, "MemberID"),
        "payer_id": _text(body, "PayerID"),
        "provider_id": _text(body, "ProviderID"),
        "emirates_id": _text(body, "EmiratesIDNumber"),
        "gross": _text(body, "Gross"),
        "patient_share": _text(body, "PatientShare"),
        "net": _text(body, "Net"),
        "gross_dec": _dec(_text(body, "Gross")),
        "patient_share_dec": _dec(_text(body, "PatientShare")),
        "net_dec": _dec(_text(body, "Net")),
        "encounter_facility": _text(encounter, "FacilityID"),
        "encounter_type": _text(encounter, "Type"),
        "encounter_start": _text(encounter, "Start"),
        "encounter_end": _text(encounter, "End"),
        "has_encounter": encounter is not None,
        "diagnoses": diagnoses,
        "activities": activities,
    }

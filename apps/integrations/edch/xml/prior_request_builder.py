"""
Prior.Request XML projection (WP-44).

Same structural rules as Claim.Submission (WP-45) but rooted at
``Prior.Request`` with an ``Authorization`` body for pre-auth use.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from xml.etree import ElementTree as ET

from apps.integrations.edch.exceptions import EdchClaimSubmissionError
from apps.integrations.edch.xml.claim_submission_builder import (
    XSI,
    activity_type_and_code,
    eclaim_date,
    format_money,
    money,
    validate_claim_amounts,
    _ENCOUNTER_TYPE_MAP,
    _serialize_single_xml,
    _text,
    MAX_CLAIM_SUBMISSION_BYTES,
)
from apps.common.enums import DiagnosisType


PRIOR_REQUEST_XSD = "PriorRequest.xsd"


@dataclass(frozen=True, slots=True)
class PriorRequestXml:
    xml_bytes: bytes
    sender_id: str
    receiver_id: str
    payer_id: str
    authorization_id: str
    disposition_flag: str
    record_count: int
    principal_count: int
    activity_count: int

    def __repr__(self) -> str:
        return (
            f"PriorRequestXml(authorization_id={self.authorization_id!r}, "
            f"sender_id={self.sender_id!r}, receiver_id={self.receiver_id!r}, "
            f"payer_id={self.payer_id!r}, disposition_flag={self.disposition_flag!r}, "
            f"bytes={len(self.xml_bytes)}, activities={self.activity_count})"
        )


def build_prior_request_xml(
    *,
    sender_id: str,
    receiver_id: str,
    payer_id: str,
    provider_id: str,
    authorization_id: str,
    member_id: str,
    emirates_id: str,
    disposition_flag: str,
    transaction_date,
    encounter_type: str,
    encounter_start,
    encounter_end=None,
    facility_id: str,
    ordering_clinician: str,
    diagnoses: list[dict],
    activities: list[dict],
    gross: Decimal,
    patient_share: Decimal,
    net: Decimal | None = None,
) -> PriorRequestXml:
    """Render one Prior.Request XML document."""
    sender_id = (sender_id or "").strip()
    receiver_id = (receiver_id or "").strip()
    payer_id = (payer_id or "").strip()
    provider_id = (provider_id or sender_id).strip()
    authorization_id = (authorization_id or "").strip()
    member_id = (member_id or "").strip()
    emirates_id = (emirates_id or "").strip()
    ordering_clinician = (ordering_clinician or "").strip()
    disposition_flag = (disposition_flag or "").strip().upper()

    if not sender_id:
        raise EdchClaimSubmissionError(
            "Header.SenderID is required (ECL-VR-052/056).", ecl_vr_id="ECL-VR-052"
        )
    if not receiver_id:
        raise EdchClaimSubmissionError(
            "Header.ReceiverID is required (ECL-VR-095/155).", ecl_vr_id="ECL-VR-095"
        )
    if not payer_id:
        raise EdchClaimSubmissionError(
            "Authorization.PayerID is required (ECL-VR-003/155).", ecl_vr_id="ECL-VR-003"
        )
    if not authorization_id:
        raise EdchClaimSubmissionError("Authorization.ID is required.")
    if not member_id:
        raise EdchClaimSubmissionError("Authorization.MemberID is required.")
    if not emirates_id:
        raise EdchClaimSubmissionError("Authorization.EmiratesIDNumber is required.")
    if not ordering_clinician:
        raise EdchClaimSubmissionError(
            "Ordering clinician is required on Prior.Request (ECL-VR-190).",
            ecl_vr_id="ECL-VR-190",
        )
    if disposition_flag not in {"TEST", "PRODUCTION"}:
        raise EdchClaimSubmissionError(
            "Header.DispositionFlag must be TEST or PRODUCTION (ECL-VR-018).",
            ecl_vr_id="ECL-VR-018",
        )
    if not activities:
        raise EdchClaimSubmissionError(
            "Prior.Request requires at least one Activity (ECL-VR-189).",
            ecl_vr_id="ECL-VR-189",
        )

    principal = [
        d for d in diagnoses if str(d.get("type") or "").lower() == "principal"
    ]
    if len(principal) != 1:
        raise EdchClaimSubmissionError(
            f"Prior.Request must have exactly one Principal diagnosis (got {len(principal)}).",
            ecl_vr_id="ECL-VR-188",
        )

    activity_nets = [money(a["net"]) for a in activities]
    auth_net = money(net) if net is not None else money(sum(activity_nets, Decimal("0.00")))
    validate_claim_amounts(
        gross=money(gross),
        patient_share=money(patient_share),
        net=auth_net,
        activity_nets=activity_nets,
    )

    enc_type = _ENCOUNTER_TYPE_MAP.get(encounter_type, encounter_type)
    if enc_type not in {"1", "2", "3", "4"}:
        enc_type = "1"

    ET.register_namespace("xsi", XSI)
    root = ET.Element("Prior.Request")
    root.set(f"{{{XSI}}}noNamespaceSchemaLocation", PRIOR_REQUEST_XSD)

    header = ET.SubElement(root, "Header")
    _text(header, "SenderID", sender_id)
    _text(header, "ReceiverID", receiver_id)
    _text(header, "TransactionDate", eclaim_date(transaction_date, field="TransactionDate"))
    _text(header, "RecordCount", "1")
    _text(header, "DispositionFlag", disposition_flag)

    auth_el = ET.SubElement(root, "Authorization")
    _text(auth_el, "ID", authorization_id)
    _text(auth_el, "MemberID", member_id)
    _text(auth_el, "PayerID", payer_id)
    _text(auth_el, "ProviderID", provider_id)
    _text(auth_el, "EmiratesIDNumber", emirates_id)
    _text(auth_el, "Gross", format_money(gross))
    _text(auth_el, "PatientShare", format_money(patient_share))
    _text(auth_el, "Net", format_money(auth_net))
    _text(auth_el, "OrderingClinician", ordering_clinician)

    encounter_el = ET.SubElement(auth_el, "Encounter")
    _text(encounter_el, "FacilityID", (facility_id or sender_id).strip())
    _text(encounter_el, "Type", enc_type)
    _text(encounter_el, "Start", eclaim_date(encounter_start, field="Encounter.Start"))
    if encounter_end is not None:
        _text(encounter_el, "End", eclaim_date(encounter_end, field="Encounter.End"))

    for diagnosis in diagnoses:
        diag_el = ET.SubElement(auth_el, "Diagnosis")
        dtype = str(diagnosis.get("type") or "")
        if dtype == DiagnosisType.PRINCIPAL or dtype.lower() == "principal":
            dtype = "Principal"
        else:
            dtype = "Secondary"
        _text(diag_el, "Type", dtype)
        _text(diag_el, "Code", str(diagnosis.get("code") or "").strip())

    for activity in activities:
        act_el = ET.SubElement(auth_el, "Activity")
        _text(act_el, "ID", str(activity.get("id") or "").strip())
        _text(
            act_el,
            "Start",
            eclaim_date(activity.get("start") or encounter_start, field="Activity.Start"),
        )
        a_type, a_code = activity_type_and_code(str(activity.get("code") or ""))
        _text(act_el, "Type", a_type)
        _text(act_el, "Code", a_code)
        qty = money(activity.get("quantity") or 1)
        _text(act_el, "Quantity", format_money(qty))
        _text(act_el, "Net", format_money(activity["net"]))
        clinician = str(activity.get("clinician") or ordering_clinician).strip()
        if not clinician:
            raise EdchClaimSubmissionError(
                "Activity.Clinician is required (ECL-VR-190).", ecl_vr_id="ECL-VR-190"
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
            "Prior.Request XML exceeds the 6MB limit (ECL-VR-096/098).",
            ecl_vr_id="ECL-VR-096",
        )

    return PriorRequestXml(
        xml_bytes=xml_bytes,
        sender_id=sender_id,
        receiver_id=receiver_id,
        payer_id=payer_id,
        authorization_id=authorization_id,
        disposition_flag=disposition_flag,
        record_count=1,
        principal_count=len(principal),
        activity_count=len(activities),
    )

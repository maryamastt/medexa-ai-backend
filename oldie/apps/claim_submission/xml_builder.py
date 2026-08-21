"""
WP-73 — FHIR R4 / DB -> DHPO `Claim.Submission` XML generation.

Per LLD §4.3.1 p.78 ("Claim.Submission (the core outbound mapping)"): the
eClaim structure is `Header -> Claim -> Encounter -> Diagnosis[] ->
Activity[] (+Observations)`, and the LLD gives the *field-level* mapping
table this module implements directly, column for column (cited inline on
each field below). Per LLD Chapter 4 §4.1 ("the adapter is the only place
non-FHIR formats exist"), this is that adapter's core transform — Group E
ownership per apps/claim_submission/README.md; kept here temporarily behind
this one function, same as scrub.py/services.py already are.

**XSD note** (see apps/claim_submission/MOCK-DATA-LEDGER.md item #6):
`xsd/ClaimSubmission_Medexa_Draft.xsd` is a self-authored draft, NOT the
authoritative DHA/eClaimLink schema — confirmed against the Dubai DHA/DHPO/
eClaimLink source before this validates a real submission. It exists so
structure/type mistakes are caught now rather than never.

**Open items the docs themselves leave unresolved** (LLD §3.9.5 p.75:
"confirm the full enumeration at build"), each with an explicit, narrow
default below: the full DHA `Activity.Type` numeric map (only `3`=CPT and
`8`=DHA-service are given by the docs/samples) and the full
`Encounter.Type`/`StartType`/`EndType` numeric maps (only `1`=outpatient is
given; Medexa's `Case` is outpatient-only today per
`apps/group_d/mappers/claim_mapper.py`, so no other value is needed yet).
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from decimal import Decimal
from pathlib import Path

from django.utils import timezone

from apps.claim_submission.models import ClaimSubmission, Resubmission
from apps.claims.models import Case
from apps.common.enums import ActivityCodeSystem, EncounterType

# LLD §3.9.5 p.75 — only these two values are actually given by the docs/
# samples ("Type 3 = CPT and Type 8 = Dubai Service Code"); the full
# enumeration (4=HCPCS, 5=?, 6=CDT dental, ...) is an open item.
_ACTIVITY_TYPE_CODE = {
    ActivityCodeSystem.CPT: "3",
    ActivityCodeSystem.DHA_SERVICE: "8",
}

# LLD §4.3.1 p.78 — "Type 1 = outpatient (no bed)" is the only value the
# docs give. `Case` is an outpatient-only work-item today (see
# claim_mapper.py DEFAULT_CLAIM_TYPE_CODE note), so Inpatient/Emergency/
# DayCase (§3.3.12, a separate, unimplemented topic) never reach this yet.
_ENCOUNTER_TYPE_CODE = {
    EncounterType.OUTPATIENT: "1",
}

# `Encounter.StartType`/`EndType` are required by the XSD but their numeric
# enumeration is never given by the four docs at all (not even one value is
# cited, unlike Activity.Type/Encounter.Type above) — "1" mirrors the only
# concrete sample available (the provided `ClaimSubmission_Dummy.xml`), used
# as an explicit, documented placeholder default until the real DHA
# enumeration is confirmed.
_DEFAULT_ENCOUNTER_START_TYPE = "1"
_DEFAULT_ENCOUNTER_END_TYPE = "1"

_DHPO_DATETIME_FMT = "%d/%m/%Y %H:%M"

XSD_PATH = Path(__file__).resolve().parent / "xsd" / "ClaimSubmission_Medexa_Draft.xsd"


def _fmt_dt(value) -> str:
    # DHPO dates are local Dubai wall-clock time; the DB/`timezone.now()`
    # store UTC (settings.USE_TZ=True), so convert before formatting.
    return timezone.localtime(value).strftime(_DHPO_DATETIME_FMT)


def _fmt_money(value: Decimal) -> str:
    return f"{Decimal(value):.2f}"


def _sub(parent: ET.Element, tag: str, text) -> ET.Element:
    el = ET.SubElement(parent, tag)
    el.text = "" if text is None else str(text)
    return el


def receiver_id_for_case(case: Case, submission: ClaimSubmission) -> str:
    """LLD §3.9.4 p.75: "Health Insurance Intermediaries ... tpa (§3.3.13) ->
    TPA / ReceiverID" — i.e. sourced from the `tpa` table via routing, not a
    literal `claim_submission` column (there isn't one; checked the LLD
    §3.3.7 schema directly). Falls back to the payer's own code when the
    claim isn't routed through a TPA — the docs don't spell out this
    fallback explicitly, it's the only sourceable value when `tpa_id` is
    NULL.

    Public (not `_`-prefixed): WP-75's `services.submit_claim_submission`
    reuses this exact value for `eclaim_payload.receiver_id` (LLD §3.3.7
    p.34) so the persisted payload metadata can never disagree with what
    the XML itself says under `Header.ReceiverID`."""
    tpa = submission.tpa or (case.coverage.tpa if case.coverage_id and case.coverage.tpa_id else None)
    return tpa.tpa_code if tpa else submission.payer.payer_code


def claim_submission_xml(
    case: Case, submission: ClaimSubmission, *, resubmission: Resubmission | None = None
) -> str:
    """Build the `Claim.Submission` XML for one `claim_submission` row.

    Read-only — does not persist an `eclaim_payload` row (that's WP-75's
    job, at actual submission time; a preview must stay "always unsigned"
    and non-transmittable per API Spec §5.7 p.62).

    `resubmission` (WP-78, optional): when supplied, an LLD §3.9.3
    `<Resubmission>` element is appended to `<Claim>` carrying its
    `Type`/`Comment`/`Attachment` — "the resubmission is tagged with the
    eClaimLink resubmission type" (SOW WP-78 p.45) is exactly this element;
    omitted entirely for a first-time submission/preview (`None`, the
    default), matching the XSD's `minOccurs="0"`.
    """
    case = (
        Case.objects.select_related("tenant", "patient", "coverage", "coverage__tpa", "encounter", "payer")
        .prefetch_related("diagnoses__code", "service_lines__code", "service_lines__observations__code")
        .get(pk=case.pk)
    )
    tenant = case.tenant
    patient = case.patient
    coverage = case.coverage
    encounter = case.encounter
    diagnoses = list(case.diagnoses.order_by("ordinal"))
    service_lines = list(case.service_lines.all())

    if encounter is None:
        raise ValueError(f"Case {case.pk} has no encounter — cannot render Claim.Submission XML.")

    root = ET.Element("Claim.Submission")
    root.set("xmlns:xsi", "http://www.w3.org/2001/XMLSchema-instance")
    # Points at our own draft schema, not the real DHA one — see module
    # docstring "XSD note". Swap to "ClaimSubmission.xsd" (matching the
    # provided WP-73 mock template) once the authoritative XSD replaces it.
    root.set("xsi:noNamespaceSchemaLocation", "ClaimSubmission_Medexa_Draft.xsd")

    header = ET.SubElement(root, "Header")
    # LLD §4.3.1 p.78: "tenant.facility_license -> Header.SenderID"
    _sub(header, "SenderID", tenant.facility_license)
    _sub(header, "ReceiverID", receiver_id_for_case(case, submission))
    # LLD §4.3.1 p.78: "(submission time) -> Header.TransactionDate" — the
    # relational source is explicitly "the actual time", not a stored
    # column; taken at XML-render time here.
    _sub(header, "TransactionDate", _fmt_dt(timezone.now()))
    _sub(header, "RecordCount", "1")
    _sub(header, "DispositionFlag", submission.disposition_flag)

    claim_el = ET.SubElement(root, "Claim")
    _sub(claim_el, "ID", submission.claim_id)
    _sub(claim_el, "MemberID", coverage.get_member_id())
    _sub(claim_el, "PayerID", submission.payer.payer_code)
    _sub(claim_el, "ProviderID", tenant.facility_license)
    _sub(claim_el, "EmiratesIDNumber", patient.get_emirates_id())
    _sub(claim_el, "Gross", _fmt_money(submission.gross_aed))
    _sub(claim_el, "PatientShare", _fmt_money(submission.patient_share_aed))
    _sub(claim_el, "Net", _fmt_money(submission.net_aed))

    encounter_el = ET.SubElement(claim_el, "Encounter")
    # LLD §4.3.1 p.78: Encounter.FacilityID sources from tenant.facility_license
    # (not encounter.facility_id) per the mapping table's explicit row.
    _sub(encounter_el, "FacilityID", tenant.facility_license)
    _sub(encounter_el, "Type", _ENCOUNTER_TYPE_CODE.get(encounter.encounter_type, "1"))
    # LLD doesn't pin the exact source column for Encounter.PatientID;
    # `patient.mrn` (the facility's own patient identifier) is the closest
    # fit — same "MRN-or-id" fallback pattern claim_mapper.py already uses.
    _sub(encounter_el, "PatientID", patient.mrn or str(patient.id))
    _sub(encounter_el, "Start", _fmt_dt(encounter.start_at))
    if encounter.end_at:
        _sub(encounter_el, "End", _fmt_dt(encounter.end_at))
    _sub(encounter_el, "StartType", _DEFAULT_ENCOUNTER_START_TYPE)
    _sub(encounter_el, "EndType", _DEFAULT_ENCOUNTER_END_TYPE)

    for diagnosis in diagnoses:
        dx_el = ET.SubElement(claim_el, "Diagnosis")
        _sub(dx_el, "Type", diagnosis.type)
        _sub(dx_el, "Code", diagnosis.code_id)

    for line in service_lines:
        activity_el = ET.SubElement(claim_el, "Activity")
        _sub(activity_el, "ID", line.activity_id)
        # No independent per-line timestamp in the schema (LLD §3.3.3) — the
        # whole case is one encounter/visit, so every activity shares its start.
        _sub(activity_el, "Start", _fmt_dt(encounter.start_at))
        _sub(activity_el, "Type", _ACTIVITY_TYPE_CODE.get(line.code_system, "3"))
        _sub(activity_el, "Code", line.code_id)
        _sub(activity_el, "Quantity", line.quantity)
        _sub(activity_el, "Net", _fmt_money(line.net_aed))
        _sub(activity_el, "Clinician", line.clinician_id)
        if line.prior_authorization_id:
            _sub(activity_el, "PriorAuthorizationID", line.prior_authorization_id)
        for obs in line.observations.all():
            obs_el = ET.SubElement(activity_el, "Observation")
            _sub(obs_el, "Type", obs.obs_type)
            _sub(obs_el, "Code", obs.code_id)
            if obs.value is not None:
                _sub(obs_el, "Value", obs.value)
            if obs.value_type:
                _sub(obs_el, "ValueType", obs.value_type)

    if resubmission is not None:
        resub_el = ET.SubElement(claim_el, "Resubmission")
        _sub(resub_el, "Type", resubmission.resubmission_type)
        _sub(resub_el, "Comment", resubmission.comment)
        if resubmission.attachment_s3_key:
            _sub(resub_el, "Attachment", resubmission.attachment_s3_key)

    xml_bytes = ET.tostring(root, encoding="UTF-8", xml_declaration=True)
    return xml_bytes.decode("utf-8")


_schema = None


def _get_schema():
    global _schema
    if _schema is None:
        import xmlschema

        _schema = xmlschema.XMLSchema(str(XSD_PATH))
    return _schema


def validate_claim_submission_xml(xml_text: str) -> list[str]:
    """Validate `xml_text` against the draft XSD (see module docstring's
    "XSD note"). Returns a list of human-readable error strings — empty
    means valid. Structure/type only; BRVR business rules are WP-72's job."""
    schema = _get_schema()
    return [str(error) for error in schema.iter_errors(xml_text)]


def render_claim_submission_xml(
    case: Case, submission: ClaimSubmission, *, resubmission: Resubmission | None = None
) -> str:
    """Build + XSD-validate in one call. Raises `ValueError` on schema
    violations — a claim that doesn't even match our own draft structure
    should never reach a preview/submission response."""
    xml_text = claim_submission_xml(case, submission, resubmission=resubmission)
    errors = validate_claim_submission_xml(xml_text)
    if errors:
        raise ValueError("Generated Claim.Submission XML failed draft-XSD validation: " + " | ".join(errors))
    return xml_text

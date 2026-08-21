"""
PA-7 — Prior.Request rail port + BRVR preflight (WP-44 / WP-52).

Industry: adapter pattern — FHIR Claim (canonical) → PriorRequest.xsd XML.
Circuit-breaker + DLQ are represented as RailResult failure modes (no silent retry storm).
Idempotent submit: same Idempotency-Key returns prior rail_ref (API Spec).
"""

from __future__ import annotations

import hashlib
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from apps.common.enums import EclaimTransactionType
from apps.preauth.types import ClinicalSnapshot
from apps.rules.models import BrvrRule


@dataclass(frozen=True, slots=True)
class BrvrIssue:
    code: str
    message: str
    blocking: bool


@dataclass(frozen=True, slots=True)
class BrvrReport:
    ok: bool
    issues: tuple[BrvrIssue, ...]
    checked: int


@dataclass(frozen=True, slots=True)
class RailResult:
    ok: bool
    rail_ref: str | None
    xml: str
    error: str | None
    circuit_open: bool = False
    duplicate: bool = False


# Simple process-local circuit breaker (CS: fail-fast under rail outage).
_failures = 0
_CIRCUIT_THRESHOLD = 5
_idempotency: dict[str, str] = {}


def reset_rail_state_for_tests() -> None:
    global _failures
    _failures = 0
    _idempotency.clear()


def brvr_preflight(snapshot: ClinicalSnapshot) -> BrvrReport:
    """
    Local structural checks aligned to Prior.Request BRVR themes.
    Full ECL-VR-* catalogue is citation-only in Group K; enforcement here is
    the subset we can prove from the snapshot before XML leaves Medexa.
    """
    issues: list[BrvrIssue] = []
    checked = 0

    checked += 1
    if not snapshot.facility_id:
        issues.append(
            BrvrIssue("ECL-VR-FACILITY", "FacilityID required", True)
        )

    checked += 1
    if not snapshot.clinician_id:
        issues.append(
            BrvrIssue("ECL-VR-044", "Clinician licence required", True)
        )

    checked += 1
    if not snapshot.service_code:
        issues.append(BrvrIssue("ECL-VR-ACTIVITY", "Activity code required", True))

    checked += 1
    if snapshot.diagnoses:
        if len(snapshot.diagnoses) != len(set(snapshot.diagnoses)):
            issues.append(
                BrvrIssue("ECL-VR-075", "Diagnosis codes must be unique", True)
            )
    else:
        # Soft warning — some orders predate coding
        issues.append(
            BrvrIssue("ECL-VR-DX", "No diagnoses on snapshot yet", False)
        )

    # Count Prior.Request BRVR register rows (verbatim catalogue presence)
    try:
        n = BrvrRule.objects.filter(
            transactions__contains=[EclaimTransactionType.PRIOR_REQUEST]
        ).count()
        checked += 1
        if n == 0:
            issues.append(
                BrvrIssue(
                    "ECL-VR-REG",
                    "BRVR Prior.Request register empty — seed baseline",
                    False,
                )
            )
    except Exception:
        pass

    blocking = [i for i in issues if i.blocking]
    return BrvrReport(ok=not blocking, issues=tuple(issues), checked=checked)


def build_prior_request_xml(
    *,
    snapshot: ClinicalSnapshot,
    disposition: str = "PRODUCTION",
) -> str:
    """
    Minimal PriorRequest.xsd-shaped XML (Medexa pipeline example).
    PHI: Emirates ID must already be tokenized upstream — we never invent EID.
    """
    root = ET.Element("PriorRequest")
    header = ET.SubElement(root, "Header")
    ET.SubElement(header, "SenderID").text = snapshot.facility_id or "UNKNOWN"
    ET.SubElement(header, "ReceiverID").text = snapshot.payer_code or "TPA-UNKNOWN"
    ET.SubElement(header, "TransactionDate").text = datetime.now(timezone.utc).strftime(
        "%d/%m/%Y %H:%M"
    )
    ET.SubElement(header, "RecordCount").text = "1"
    ET.SubElement(header, "DispositionFlag").text = disposition

    enc = ET.SubElement(root, "Encounter")
    ET.SubElement(enc, "FacilityID").text = snapshot.facility_id or ""
    ET.SubElement(enc, "Type").text = "2"
    patient = ET.SubElement(enc, "Patient")
    ET.SubElement(patient, "ID").text = str(snapshot.patient_id)
    ET.SubElement(patient, "EmiratesID").text = "[TOKENIZED]"
    clinician = ET.SubElement(enc, "Clinician")
    ET.SubElement(clinician, "LicenseID").text = snapshot.clinician_id or ""

    for i, dx in enumerate(snapshot.diagnoses or ("Z00.00",), start=1):
        diagnosis = ET.SubElement(enc, "Diagnosis")
        ET.SubElement(diagnosis, "Type").text = "Principal" if i == 1 else "Secondary"
        ET.SubElement(diagnosis, "Code").text = str(dx).replace(".", "")

    activity = ET.SubElement(enc, "Activity")
    ET.SubElement(activity, "ID").text = "1"
    ET.SubElement(activity, "Start").text = datetime.now(timezone.utc).strftime(
        "%d/%m/%Y %H:%M"
    )
    ET.SubElement(activity, "Type").text = "3"
    ET.SubElement(activity, "Code").text = snapshot.service_code
    ET.SubElement(activity, "Quantity").text = str(
        float((snapshot.facts or {}).get("quantity") or 1)
    )
    ET.SubElement(activity, "Net").text = "0.00"
    ET.SubElement(activity, "ClinicianNotes").text = (
        f"Pre-auth for {snapshot.service_label}"
    )[:500]

    return ET.tostring(root, encoding="unicode")


def submit_prior_request(
    *,
    snapshot: ClinicalSnapshot,
    idempotency_key: str,
    disposition: str = "PRODUCTION",
    force_fail: bool = False,
) -> RailResult:
    """
    Simulated DHPO upload (Memory rail). Real SOAP/PKI goes behind same signature.
    """
    global _failures

    if _failures >= _CIRCUIT_THRESHOLD:
        return RailResult(
            ok=False,
            rail_ref=None,
            xml="",
            error="circuit_open",
            circuit_open=True,
        )

    key = hashlib.sha256(idempotency_key.encode()).hexdigest()
    if key in _idempotency:
        return RailResult(
            ok=True,
            rail_ref=_idempotency[key],
            xml="",
            error=None,
            duplicate=True,
        )

    report = brvr_preflight(snapshot)
    xml = build_prior_request_xml(snapshot=snapshot, disposition=disposition)
    if not report.ok:
        return RailResult(
            ok=False,
            rail_ref=None,
            xml=xml,
            error="SCRUB_BLOCKED:"
            + ",".join(i.code for i in report.issues if i.blocking),
        )

    if force_fail:
        _failures += 1
        return RailResult(ok=False, rail_ref=None, xml=xml, error="transport_error")

    ref = f"PA-RAIL-{uuid4().hex[:12].upper()}"
    _idempotency[key] = ref
    _failures = 0
    return RailResult(ok=True, rail_ref=ref, xml=xml, error=None)

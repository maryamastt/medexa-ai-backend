"""Slice C application service — Encounter clinical write path."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.constants import CODE_DOMAIN_RULE, CODE_INVALID_CODE
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.canonical.profiles.encounter import build_encounter_fhir
from apps.canonical.provenance import DjangoProvenanceWriter
from apps.canonical.quarantine import DjangoQuarantineStore
from apps.canonical.services import CanonicalWriteService, DjangoAuditWriter
from apps.canonical.terminology import DjangoTerminologyService
from apps.canonical.validation.pipeline import Wp41Validator
from apps.canonical.wiring import build_relational_store


def build_clinical_write_service() -> CanonicalWriteService:
    """Same FhirStore door as Patient; terminology uses dict_icd10cm / dict_cpt."""
    return CanonicalWriteService(
        validator=Wp41Validator(DjangoTerminologyService()),
        store=build_relational_store(),
        quarantine=DjangoQuarantineStore(),
        provenance=DjangoProvenanceWriter(),
        audit=DjangoAuditWriter(),
    )


def create_encounter(
    *,
    tenant_id: UUID,
    patient_fhir_id: str,
    facility_id: str,
    clinician_licence: str,
    start_at: str,
    actor: str = "system",
    encounter_class: str = "OUTPATIENT",
    end_at: str | None = None,
    case_id: str | None = None,
    presenting_complaint: str | None = None,
    diagnoses: list | None = None,
    service_lines: list | None = None,
):
    fhir = build_encounter_fhir(
        patient_fhir_id=patient_fhir_id,
        facility_id=facility_id,
        clinician_licence=clinician_licence,
        start_at=start_at,
        encounter_class=encounter_class,
        end_at=end_at,
        case_id=case_id,
        presenting_complaint=presenting_complaint,
        diagnoses=diagnoses,
        service_lines=service_lines,
    )
    svc = build_clinical_write_service()
    try:
        return svc.write(
            fhir,
            tenant_id=tenant_id,
            actor=actor,
            source="api.encounters.create",
            deciding_agent="system",
        )
    except ValueError as exc:
        msg = str(exc)
        code = (
            CODE_INVALID_CODE
            if "Unknown" in msg or "not in dict" in msg
            else CODE_DOMAIN_RULE
        )
        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="encounter",
                    issue="persist_failed",
                    code=code,
                    http_status=422,
                )
            ],
            message=msg,
        ) from exc

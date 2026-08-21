"""
Populates the WP-41 profile registry at app start-up (see
apps/group_d/apps.py GroupDConfig.ready()).

Phase 1 minimum slice registers: Patient (WP-32). Coverage / Encounter /
Condition / Procedure / Claim / AuditEvent / Provenance are added here as
each WP lands; WP-34/36/38 remain unregistered (stubbed) until Phase 4/3
per MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §14.
"""
from __future__ import annotations

import json
from pathlib import Path

from apps.group_d.validation.invariants import (
    audit_event_has_agent,
    claim_has_diagnosis,
    claim_has_focal_insurance,
    claim_has_item,
    condition_category_is_encounter_diagnosis,
    condition_code_has_icd10cm_coding,
    coverage_has_member_identifier,
    coverage_has_payor,
    patient_has_identifying_identifier,
    patient_identifiers_are_unique_by_system,
    procedure_code_has_coding,
    provenance_has_agent,
    provenance_has_target,
)
from apps.group_d.validation.registry import registry

PROFILES_DIR = Path(__file__).resolve().parent.parent / "profiles"


def _load_profile(filename: str) -> dict:
    with open(PROFILES_DIR / filename, encoding="utf-8") as f:
        return json.load(f)


def register_all() -> None:
    _register_patient()
    _register_coverage()
    _register_encounter()
    _register_condition()
    _register_procedure()
    _register_claim()
    _register_audit_event()
    _register_provenance()


def _register_patient() -> None:
    from apps.group_d.types.patient import PROFILE_VERSION, FhirPatient

    profile = _load_profile("patient.json")
    registry.register(
        resource_type="Patient",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirPatient,
        invariants=[
            patient_has_identifying_identifier,
            patient_identifiers_are_unique_by_system,
        ],
    )


def _register_coverage() -> None:
    from apps.group_d.types.coverage import PROFILE_VERSION, FhirCoverage

    profile = _load_profile("coverage.json")
    registry.register(
        resource_type="Coverage",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirCoverage,
        invariants=[coverage_has_member_identifier, coverage_has_payor],
    )


def _register_encounter() -> None:
    from apps.group_d.types.encounter import PROFILE_VERSION, FhirEncounter

    profile = _load_profile("encounter.json")
    registry.register(
        resource_type="Encounter",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirEncounter,
        invariants=[],
    )


def _register_condition() -> None:
    from apps.group_d.types.condition import PROFILE_VERSION, FhirCondition

    profile = _load_profile("condition.json")
    registry.register(
        resource_type="Condition",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirCondition,
        invariants=[condition_code_has_icd10cm_coding, condition_category_is_encounter_diagnosis],
    )


def _register_procedure() -> None:
    from apps.group_d.types.procedure import PROFILE_VERSION, FhirProcedure

    profile = _load_profile("procedure.json")
    registry.register(
        resource_type="Procedure",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirProcedure,
        invariants=[procedure_code_has_coding],
    )


def _register_claim() -> None:
    from apps.group_d.types.claim import PROFILE_VERSION, FhirClaim

    profile = _load_profile("claim.json")
    registry.register(
        resource_type="Claim",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirClaim,
        invariants=[claim_has_focal_insurance, claim_has_diagnosis, claim_has_item],
    )


def _register_audit_event() -> None:
    from apps.group_d.types.audit_event import PROFILE_VERSION, FhirAuditEvent

    profile = _load_profile("audit_event.json")
    registry.register(
        resource_type="AuditEvent",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirAuditEvent,
        invariants=[audit_event_has_agent],
    )


def _register_provenance() -> None:
    from apps.group_d.types.provenance import PROFILE_VERSION, FhirProvenance

    profile = _load_profile("provenance.json")
    registry.register(
        resource_type="Provenance",
        version=PROFILE_VERSION,
        profile=profile,
        pydantic_type=FhirProvenance,
        invariants=[provenance_has_target, provenance_has_agent],
    )

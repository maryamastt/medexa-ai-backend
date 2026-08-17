"""Slice B application service: create Patient / Coverage via WP-41 write path."""

from __future__ import annotations

from uuid import UUID

from apps.canonical.profiles.coverage import build_coverage_fhir
from apps.canonical.profiles.patient import build_patient_fhir
from apps.canonical.provenance import DjangoProvenanceWriter, MemoryProvenanceWriter
from apps.canonical.quarantine import DjangoQuarantineStore, MemoryQuarantineStore
from apps.canonical.services import (
    CanonicalWriteService,
    DjangoAuditWriter,
    MemoryAuditWriter,
)
from apps.canonical.store.memory import MemoryFhirStore
from apps.canonical.terminology import MemoryTerminologyService
from apps.canonical.validation.pipeline import Wp41Validator
from apps.canonical.wiring import build_relational_store
from apps.claims.models import Payer


def build_write_service(*, use_db: bool = True) -> CanonicalWriteService:
    terms = MemoryTerminologyService()  # Patient create does not need ICD yet
    validator = Wp41Validator(terms)
    if use_db:
        return CanonicalWriteService(
            validator=validator,
            store=build_relational_store(),
            quarantine=DjangoQuarantineStore(),
            provenance=DjangoProvenanceWriter(),
            audit=DjangoAuditWriter(),
        )
    return CanonicalWriteService(
        validator=validator,
        store=MemoryFhirStore(),
        quarantine=MemoryQuarantineStore(),
        provenance=MemoryProvenanceWriter(),
        audit=MemoryAuditWriter(),
    )


def create_patient(
    *,
    tenant_id: UUID,
    emirates_id: str,
    full_name: str,
    actor: str = "system",
    **kwargs,
):
    fhir = build_patient_fhir(emirates_id=emirates_id, full_name=full_name, **kwargs)
    svc = build_write_service(use_db=True)
    return svc.write(
        fhir,
        tenant_id=tenant_id,
        actor=actor,
        source="api.patients.create",
        deciding_agent="system",
    )


def create_coverage(
    *,
    tenant_id: UUID,
    patient_fhir_id: str,
    payer_code: str,
    member_id: str,
    actor: str = "system",
    **kwargs,
):
    payer = Payer.objects.filter(payer_code=payer_code).first()
    recognized = payer is not None and payer.active
    display = payer.name if payer else payer_code
    fhir = build_coverage_fhir(
        patient_fhir_id=patient_fhir_id,
        payer_code=payer_code,
        payer_display=display,
        member_id=member_id,
        payer_recognized=recognized,
        **kwargs,
    )
    if not recognized:
        # Fail before write — matches BIG 4 "flag, do not silent default".
        from apps.canonical.errors import CanonicalValidationError, Issue
        from apps.canonical.constants import CODE_DOMAIN_RULE

        raise CanonicalValidationError(
            issues=[
                Issue(
                    path="payor",
                    issue="unrecognized_payer",
                    code=CODE_DOMAIN_RULE,
                    value=payer_code,
                    http_status=422,
                )
            ],
            message="Payer is not in the registry; route to human review.",
        )
    svc = build_write_service(use_db=True)
    return svc.write(
        fhir,
        tenant_id=tenant_id,
        actor=actor,
        source="api.coverages.create",
        deciding_agent="system",
    )
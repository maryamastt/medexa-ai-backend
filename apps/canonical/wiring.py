"""Register relational mappers on the FhirStore door."""

from __future__ import annotations

from apps.canonical.mappers.audit import put_audit_event_row, put_provenance_row
from apps.canonical.mappers.claim import put_claim_response_row, put_claim_row
from apps.canonical.mappers.coverage import put_coverage_row
from apps.canonical.mappers.eligibility import (
    put_eligibility_request_row,
    put_eligibility_response_row,
)
from apps.canonical.mappers.encounter import put_encounter_row
from apps.canonical.mappers.eob import put_eob_row, put_payment_reconciliation_row
from apps.canonical.mappers.patient import put_patient_row
from apps.canonical.store.relational import RelationalFhirStore


def build_relational_store() -> RelationalFhirStore:
    store = RelationalFhirStore()
    store.register("Patient", put_patient_row)
    store.register("Coverage", put_coverage_row)
    store.register("Encounter", put_encounter_row)
    store.register("Claim", put_claim_row)
    store.register("ClaimResponse", put_claim_response_row)
    store.register("CoverageEligibilityRequest", put_eligibility_request_row)
    store.register("CoverageEligibilityResponse", put_eligibility_response_row)
    store.register("ExplanationOfBenefit", put_eob_row)
    store.register("PaymentReconciliation", put_payment_reconciliation_row)
    store.register("AuditEvent", put_audit_event_row)
    store.register("Provenance", put_provenance_row)
    return store
